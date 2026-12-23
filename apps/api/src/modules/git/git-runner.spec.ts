import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { commitFiles, gitSync, gitTestConfig, tempStorageRoot } from '../../../test/helpers/git-fixture.js';
import { GitError, GitOutputTooLargeError, GitTimeoutError, GitUnavailableError } from './git.errors.js';
import { GIT_SUBCOMMANDS, GitRunner, TRANSPORT_SUBCOMMANDS } from './git-runner.js';
import { Semaphore } from './semaphore.js';

describe('GitRunner (real git)', () => {
  let root: string;
  let runner: GitRunner;
  let repo: string;

  beforeAll(async () => {
    root = tempStorageRoot();
    runner = new GitRunner(gitTestConfig(root));
    await runner.onModuleInit();
    repo = join(root, 'repositories', 'r.git');
    mkdirSync(join(root, 'repositories'), { recursive: true });
    gitSync(null, ['init', '--bare', '--template=', '-q', repo]);
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  describe('archive (ADR-044 §8)', () => {
    let commit: string;
    const out = (name: string) => join(root, 'tmp', name);
    beforeAll(() => {
      mkdirSync(join(root, 'tmp'), { recursive: true });
      commit = commitFiles(repo, [
        { path: 'a.txt', content: 'hello\n' },
        { path: 'secret/skip.txt', content: 'x\n' },
        { path: '.gitattributes', content: 'secret export-ignore\n' },
      ], { branch: 'main' });
    });

    it('writes zip and tar.gz with the prefix; honours export-ignore', async () => {
      await runner.archive({ gitDir: repo, args: ['--format=zip', '--prefix=r-main/', '--end-of-options', commit], outputPath: out('a.zip'), maxBytes: 1 << 20, timeoutMs: 10_000 });
      expect(readFileSync(out('a.zip')).subarray(0, 4).toString('latin1')).toBe('PK\x03\x04');
      await runner.archive({ gitDir: repo, args: ['--format=tar.gz', '--prefix=r-main/', '--end-of-options', commit], outputPath: out('a.tgz'), maxBytes: 1 << 20, timeoutMs: 10_000 });
      const tar = gunzipSync(readFileSync(out('a.tgz'))).toString('latin1');
      expect(tar).toContain('r-main/a.txt');
      expect(tar).not.toContain('skip.txt');
    });

    it('kills the process past the size limit; never overwrites; stays inside the root', async () => {
      await expect(
        runner.archive({ gitDir: repo, args: ['--format=tar.gz', '--end-of-options', commit], outputPath: out('big.tgz'), maxBytes: 10, timeoutMs: 10_000 }),
      ).rejects.toBeInstanceOf(GitOutputTooLargeError);
      writeFileSync(out('exists.zip'), 'keep');
      await expect(
        runner.archive({ gitDir: repo, args: ['--format=zip', '--end-of-options', commit], outputPath: out('exists.zip'), maxBytes: 1 << 20, timeoutMs: 10_000 }),
      ).rejects.toBeInstanceOf(GitError);
      expect(readFileSync(out('exists.zip'), 'utf8')).toBe('keep');
      await expect(runner.archive({ gitDir: repo, args: ['--format=zip', commit], outputPath: '/tmp/outside.zip', maxBytes: 1, timeoutMs: 1_000 })).rejects.toThrow(
        'path outside the storage root',
      );
      await expect(
        runner.archive({ gitDir: repo, args: ['--format=zip', '--end-of-options', 'nope'], outputPath: out('nope.zip'), maxBytes: 1 << 20, timeoutMs: 10_000 }),
      ).rejects.toThrow('git archive exited with 128');
    });
  });

  it('reports the git version and accepts >= 2.45', async () => {
    const [major, minor] = await runner.version();
    expect(major * 100 + minor).toBeGreaterThanOrEqual(245);
  });

  it.each(['daemon', 'fetch', 'clone', 'upload-archive', 'remote', '-c', '--exec-path=/tmp', 'submodule', ''])(
    'refuses subcommand %j without starting a process',
    async (subcommand) => {
      await expect(runner.run({ args: [subcommand, 'x'] })).rejects.toThrow(/not allowed/);
    },
  );

  it('keeps upload-archive out of the allowlist (ADR-033)', () => {
    expect(GIT_SUBCOMMANDS.has('upload-archive')).toBe(false);
    expect(GIT_SUBCOMMANDS.has('hash-object')).toBe(true);
  });

  it('never runs a shell: metacharacters are plain arguments', async () => {
    const marker = join(root, 'pwned');
    for (const payload of [`$(touch ${marker})`, `; touch ${marker}`, `\`touch ${marker}\``, `| touch ${marker}`]) {
      const result = await runner.run({ args: ['check-ref-format', '--branch', payload] });
      expect(result.exitCode).not.toBe(0);
    }
    expect(existsSync(marker)).toBe(false);
  });

  it('builds the environment from scratch: no inherited config or GIT_* variables', async () => {
    const saved = { ...process.env };
    Object.assign(process.env, {
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'core.pager',
      GIT_CONFIG_VALUE_0: 'evil-pager',
      GIT_DIR: '/etc',
      GIT_EXEC_PATH: '/tmp',
    });
    try {
      const result = await runner.run({ args: ['config', '--list', '--show-origin'], gitDir: repo });
      const out = result.stdout.toString();
      expect(result.exitCode).toBe(0);
      expect(out).not.toContain('evil-pager');
      // Only the repository file and our own -c hardening flags.
      for (const line of out.trim().split('\n')) expect(line).toMatch(/^(file:|command line:)/);
      expect(out).toContain('command line:\tprotocol.allow=never');
      expect(out).toContain('command line:\tcore.fsmonitor=false');
    } finally {
      process.env = saved;
    }
  });

  it('allows only listed extra environment variables, without line breaks', async () => {
    await expect(runner.run({ args: ['rev-parse', '--git-dir'], gitDir: repo, extraEnv: { GIT_DIR: '/etc' } })).rejects.toThrow(/not allowed/);
    await expect(
      runner.run({ args: ['rev-parse', '--git-dir'], gitDir: repo, extraEnv: { GIT_AUTHOR_NAME: 'a\nb' } }),
    ).rejects.toThrow(/invalid value/);
  });

  it('refuses a git dir outside the storage root', async () => {
    await expect(runner.run({ args: ['rev-parse', '--git-dir'], gitDir: '/etc' })).rejects.toThrow(/outside/);
    await expect(runner.run({ args: ['rev-parse', '--git-dir'], gitDir: join(root, '..', 'x') })).rejects.toThrow(/outside/);
  });

  it('returns a non-zero exit code with truncated stderr instead of throwing', async () => {
    const result = await runner.run({ args: ['rev-parse', '--verify', '--end-of-options', 'nope^{commit}'], gitDir: repo });
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr.length).toBeLessThanOrEqual(4096);
  });

  it('kills the process when the output exceeds the limit', async () => {
    const oid = (await runner.run({ args: ['hash-object', '-w', '--stdin'], gitDir: repo, stdin: 'y'.repeat(100_000) })).stdout
      .toString()
      .trim();
    await expect(runner.run({ args: ['cat-file', 'blob', oid], gitDir: repo, maxOutputBytes: 1_000 })).rejects.toBeInstanceOf(
      GitOutputTooLargeError,
    );
    const ok = await runner.run({ args: ['cat-file', 'blob', oid], gitDir: repo, maxOutputBytes: 100_000 });
    expect(ok.stdout.length).toBe(100_000);
  });

  describe('stream (transport)', () => {
    const collect = () => {
      const output = new PassThrough();
      const chunks: Buffer[] = [];
      output.on('data', (c: Buffer) => chunks.push(c));
      return { output, text: () => Buffer.concat(chunks).toString('latin1') };
    };

    it.each(['log', 'upload-archive', 'archive', 'config', ''])('serves only upload-pack and receive-pack, not %j', async (cmd) => {
      const { output } = collect();
      await expect(runner.stream({ args: [cmd], gitDir: repo, input: Readable.from([]), output })).rejects.toThrow(/not allowed/);
      expect([...TRANSPORT_SUBCOMMANDS].sort()).toEqual(['receive-pack', 'upload-pack']);
    });

    it('advertises refs with the real upload-pack and leaves the output open for the caller', async () => {
      const commit = commitFiles(repo, [{ path: 'a.txt', content: 'a' }], { branch: 'main' });
      const { output, text } = collect();
      const result = await runner.stream({
        args: ['upload-pack', '--stateless-rpc', '--http-backend-info-refs'],
        gitDir: repo,
        input: Readable.from([]),
        output,
      });
      expect(result.exitCode).toBe(0);
      expect(text()).toContain(`${commit} refs/heads/main`);
      expect(output.writableEnded).toBe(false);
    });

    it('refuses a repository outside the storage root', async () => {
      const { output } = collect();
      await expect(runner.stream({ args: ['upload-pack'], gitDir: '/etc', input: Readable.from([]), output })).rejects.toThrow(/outside/);
    });

    it('checks that path variables stay inside the storage root', async () => {
      await expect(
        runner.run({ args: ['rev-parse', '--git-dir'], gitDir: repo, extraEnv: { GIT_ALTERNATE_OBJECT_DIRECTORIES: `${repo}/objects:/etc` } }),
      ).rejects.toThrow(/outside/);
      const ok = await runner.run({ args: ['rev-parse', '--git-dir'], gitDir: repo, extraEnv: { GIT_OBJECT_DIRECTORY: join(repo, 'objects') } });
      expect(ok.exitCode).toBe(0);
    });
  });

  describe('with a stand-in binary', () => {
    function fakeGitPath(body: string): string {
      const bin = join(root, `fake-${Math.random().toString(36).slice(2)}`);
      writeFileSync(bin, `#!/bin/sh\n${body}\n`);
      chmodSync(bin, 0o755);
      return bin;
    }
    function fakeGit(body: string): GitRunner {
      return new GitRunner(gitTestConfig(root, { GIT_BINARY: fakeGitPath(body) }));
    }

    it('terminates a process that runs past its timeout', async () => {
      const slow = fakeGit('exec sleep 30');
      const started = Date.now();
      await expect(slow.run({ args: ['log'], timeoutMs: 200 })).rejects.toBeInstanceOf(GitTimeoutError);
      expect(Date.now() - started).toBeLessThan(5_000);
    });

    it('escalates to SIGKILL when SIGTERM is ignored', async () => {
      // The script reports when its TERM trap is in place; only then may the timeout fire.
      const stubborn = fakeGit("trap '' TERM; echo ready; while :; do sleep 1; done");
      const started = Date.now();
      // 1.5 s leaves the shell time to install the trap even on a loaded machine.
      await expect(stubborn.run({ args: ['log'], timeoutMs: 1_500 })).rejects.toBeInstanceOf(GitTimeoutError);
      // SIGTERM at 1.5 s is ignored; SIGKILL follows 2 s later.
      expect(Date.now() - started).toBeGreaterThanOrEqual(3_400);
      expect(Date.now() - started).toBeLessThan(9_000);
    }, 15_000);

    it('stops when the caller aborts', async () => {
      const slow = fakeGit('exec sleep 30');
      const controller = new AbortController();
      const pending = slow.run({ args: ['log'], signal: controller.signal });
      setTimeout(() => controller.abort(), 100);
      await expect(pending).rejects.toThrow('aborted');
    });

    it('forces the platform hooks, the push size limit and no detached auto maintenance on receive-pack', async () => {
      const echo = fakeGit('echo "$@"');
      const output = new PassThrough();
      const chunks: Buffer[] = [];
      output.on('data', (c: Buffer) => chunks.push(c));
      await echo.stream({ args: ['receive-pack', '--stateless-rpc'], gitDir: repo, input: Readable.from([]), output });
      const argv = Buffer.concat(chunks).toString();
      expect(argv).toContain(`core.hooksPath=${join(root, 'hooks')}`);
      expect(argv).toContain(`receive.maxInputSize=${64 * 1024 * 1024}`);
      expect(argv).toContain('receive.autogc=false');
      expect(argv.trim().endsWith(`receive-pack --stateless-rpc ${repo}`)).toBe(true);
    });

    it('kills a transport that stays idle, and one whose client went away', async () => {
      const idle = new GitRunner(gitTestConfig(root, { GIT_BINARY: fakeGitPath('exec sleep 30'), GIT_TRANSPORT_IDLE_TIMEOUT_MS: 300 }));
      const started = Date.now();
      await expect(
        idle.stream({ args: ['upload-pack'], gitDir: repo, input: new PassThrough(), output: new PassThrough() }),
      ).rejects.toBeInstanceOf(GitTimeoutError);
      expect(Date.now() - started).toBeLessThan(5_000);

      const controller = new AbortController();
      const pending = fakeGit('exec sleep 30').stream({
        args: ['upload-pack'],
        gitDir: repo,
        input: new PassThrough(),
        output: new PassThrough(),
        signal: controller.signal,
      });
      setTimeout(() => controller.abort(), 100);
      await expect(pending).rejects.toThrow('aborted');
    });

    it('refuses to start with a git older than 2.45', async () => {
      await expect(fakeGit("echo 'git version 2.39.5'").onModuleInit()).rejects.toThrow(/too old/);
    });

    it('reports a missing binary as unavailable', async () => {
      const missing = new GitRunner(gitTestConfig(root, { GIT_BINARY: join(root, 'no-such-git') }));
      await expect(missing.run({ args: ['log'] })).rejects.toBeInstanceOf(GitUnavailableError);
    });
  });
});

describe('Semaphore', () => {
  it('limits holders, hands slots to waiters in order and rejects past the queue limit', async () => {
    const sem = new Semaphore(2, 1);
    const a = await sem.acquire();
    const b = await sem.acquire();
    const order: string[] = [];
    const waiting = sem.acquire().then((release) => {
      order.push('c');
      return release;
    });
    await expect(sem.acquire()).rejects.toBeInstanceOf(GitError);
    expect(sem.queued).toBe(1);
    a();
    a(); // releasing twice is harmless
    const c = await waiting;
    expect(order).toEqual(['c']);
    expect(sem.inUse).toBe(2);
    b();
    c();
    expect(sem.inUse).toBe(0);
  });
});
