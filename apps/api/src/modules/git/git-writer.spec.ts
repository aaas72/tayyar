import type { AppConfig } from '../../core/config/env.js';
import type { GitRunner } from './git-runner.js';
import { GitWriter, pullRef } from './git-writer.js';

/** updateRef only touches branches, tags and pull request heads (ADR-042 §3). */
describe('GitWriter.updateRef ref allow-list', () => {
  const run = vi.fn(async () => ({ exitCode: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }));
  const writer = new GitWriter({ run } as unknown as GitRunner, {} as AppConfig);
  const oid = 'a'.repeat(40);
  const zero = '0'.repeat(40);

  beforeEach(() => run.mockClear());

  it.each(['refs/heads/main', 'refs/heads/feature/x', 'refs/tags/v1', 'refs/pull/1/head', 'refs/pull/2147483647/head', pullRef(42)])('allows %s', async (ref) => {
    await expect(writer.updateRef('/g', ref, oid, zero)).resolves.toBe(true);
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ args: ['update-ref', ref, oid, zero], pool: 'write' }));
  });

  it.each(['HEAD', 'refs/pull/0/head', 'refs/pull/01/head', 'refs/pull/1/merge', 'refs/pull/1/head/x', 'refs/pull/x/head', 'refs/notes/commits', 'refs/remotes/origin/main', 'refs/pull/12345678901/head'])(
    'refuses %s without running git',
    async (ref) => {
      await expect(writer.updateRef('/g', ref, oid, zero)).rejects.toThrow('invalid ref');
      expect(run).not.toHaveBeenCalled();
    },
  );
});

describe('GitWriter.mergeTree / commitTree', () => {
  const ok = (stdout: string, exitCode = 0) => ({ exitCode, stdout: Buffer.from(stdout), stderr: Buffer.alloc(0) });
  const run = vi.fn();
  const writer = new GitWriter({ run } as unknown as GitRunner, { GIT_COMMITTER_NAME: 'Tayyar', GIT_COMMITTER_EMAIL: 'noreply@tayyar.invalid' } as AppConfig);
  const tree = 't'.repeat(40);

  beforeEach(() => run.mockReset());

  it('clean merge: the tree, no conflicts; revisions after --end-of-options', async () => {
    run.mockResolvedValue(ok(`${tree}\0`));
    await expect(writer.mergeTree('/g', 'a'.repeat(40), 'b'.repeat(40))).resolves.toEqual({ tree, conflicts: [] });
    expect(run.mock.calls[0]![0]).toMatchObject({ pool: 'write', args: ['merge-tree', '--write-tree', '-z', '--name-only', '--no-messages', '--end-of-options', 'a'.repeat(40), 'b'.repeat(40)] });
  });

  it('exit 1: the conflicting paths, each once, names with spaces and newlines intact', async () => {
    run.mockResolvedValue(ok(`${tree}\0a b.txt\0a b.txt\0new\nline\0\0`, 1));
    await expect(writer.mergeTree('/g', 'x', 'y', 'read')).resolves.toEqual({ tree, conflicts: ['a b.txt', 'new\nline'] });
    expect(run.mock.calls[0]![0]).toMatchObject({ pool: 'read' });
  });

  it('other exit codes fail', async () => {
    run.mockResolvedValue(ok('', 128));
    await expect(writer.mergeTree('/g', 'x', 'y')).rejects.toThrow();
  });

  it('commitTree: parents in order, message through stdin with a final newline, author and platform committer', async () => {
    run.mockResolvedValue(ok('c'.repeat(40) + '\n'));
    const date = new Date('2026-12-06T10:00:00Z');
    await expect(
      writer.commitTree('/g', { tree, parents: ['p1', 'p2'], message: '--not-an-option', author: { name: 'Ayşe', email: 'ayse@example.invalid' }, date }),
    ).resolves.toBe('c'.repeat(40));
    const call = run.mock.calls[0]![0];
    expect(call.args).toEqual(['commit-tree', '-p', 'p1', '-p', 'p2', '-F', '-', '--end-of-options', tree]);
    expect(call.stdin).toBe('--not-an-option\n');
    expect(call.extraEnv).toMatchObject({ GIT_AUTHOR_NAME: 'Ayşe', GIT_AUTHOR_EMAIL: 'ayse@example.invalid', GIT_COMMITTER_NAME: 'Tayyar', GIT_AUTHOR_DATE: date.toISOString() });
  });
});
