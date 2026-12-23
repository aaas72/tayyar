import { rmSync } from 'node:fs';
import { gitSync, gitTestConfig, tempStorageRoot } from '../../../test/helpers/git-fixture.js';
import { GitRunner } from './git-runner.js';
import { GitWriter } from './git-writer.js';
import { RepoStorage } from './repo-storage.js';
import { TreeEditFailure, type TreeChange } from './tree-edit.js';

const REPO = '0193a3c0-1111-7abc-8def-00000000ab01';
const EMPTY = '0193a3c0-1111-7abc-8def-00000000ab02';
const author = { name: 'Ayşe Yılmaz', email: 'ayse@example.invalid' };
const date = new Date('2026-12-13T10:00:00Z');
const text = (s: string) => Buffer.from(s, 'utf8');

/** ADR-067 §4: browser changes become one commit; only changed trees are rewritten. */
describe('GitWriter.commitChanges (real git)', () => {
  let root: string;
  let writer: GitWriter;
  let dir: string;
  let emptyDir: string;
  let base: string;

  const ls = (commit: string) => gitSync(dir, ['ls-tree', '-r', commit]);
  const show = (commit: string, path: string) => gitSync(dir, ['show', `${commit}:${path}`]);
  const commit = (changes: TreeChange[], parent: string | null = base, gitDir = dir) =>
    writer.commitChanges(gitDir, { parent, changes, message: 'Web değişikliği', author, date });
  const fails = async (changes: TreeChange[]) => {
    try {
      await commit(changes);
    } catch (err) {
      if (err instanceof TreeEditFailure) return err.detail;
      throw err;
    }
    throw new Error('expected a failure');
  };

  beforeAll(async () => {
    root = tempStorageRoot();
    const config = gitTestConfig(root);
    const runner = new GitRunner(config);
    await runner.onModuleInit();
    const storage = new RepoStorage(config, runner);
    await storage.onModuleInit();
    writer = new GitWriter(runner, config);
    await storage.create(REPO, 'main', async (d) => {
      const blob = (s: string) => gitSync(d, ['hash-object', '-w', '--stdin'], s);
      const sub = gitSync(d, ['mktree'], `100644 blob ${blob('# B\n')}\tb.md\n`);
      const docs = gitSync(d, ['mktree'], `100644 blob ${blob('# A\n')}\ta.md\n040000 tree ${sub}\tsub\n`);
      const tree = gitSync(
        d,
        ['mktree'],
        [
          `100644 blob ${blob('# Demo\r\n')}\tREADME.md`,
          `100755 blob ${blob('#!/bin/sh\necho hi\n')}\trun.sh`,
          `040000 tree ${docs}\tdocs`,
          `120000 blob ${blob('README.md')}\tlink`,
          `160000 commit ${'1'.repeat(40)}\tmodul`,
          '',
        ].join('\n'),
      );
      const c = await writer.commitTree(d, { tree, parents: [], message: 'ilk', author, date });
      gitSync(d, ['update-ref', 'refs/heads/main', c]);
    });
    await storage.create(EMPTY, 'main');
    dir = storage.pathFor(REPO);
    emptyDir = storage.pathFor(EMPTY);
    base = gitSync(dir, ['rev-parse', 'refs/heads/main']);
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('edits one file: only it changes, modes and other entries stay; author is the user, the parent is the base', async () => {
    const r = await commit([{ op: 'put', path: 'README.md', content: text('# Demo\r\nYeni satır\r\n') }]);
    expect(r.unchanged).toBe(false);
    expect(show(r.commit, 'README.md')).toBe('# Demo\r\nYeni satır');
    const before = ls(base).split('\n').filter((l) => !l.endsWith('README.md'));
    const after = ls(r.commit).split('\n').filter((l) => !l.endsWith('README.md'));
    expect(after).toEqual(before); // run.sh 100755, link 120000, modul 160000, docs/… untouched
    expect(gitSync(dir, ['log', '-1', '--format=%an <%ae>|%P|%s', r.commit])).toBe(`Ayşe Yılmaz <ayse@example.invalid>|${base}|Web değişikliği`);
    gitSync(dir, ['fsck', '--strict', '--no-dangling']);
  });

  it('creates files in new nested folders, uploads bytes as they are, in one commit', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x0a, 0x0d]);
    const r = await commit([
      { op: 'put', path: 'yeni/klasör/not.md', content: text('not\n'), create: true },
      { op: 'put', path: 'docs/sub/logo.png', content: png },
    ]);
    expect(show(r.commit, 'yeni/klasör/not.md')).toBe('not');
    const oid = gitSync(dir, ['rev-parse', `${r.commit}:docs/sub/logo.png`]);
    expect(oid).toBe(gitSync(dir, ['hash-object', '--stdin'], png)); // the very bytes
    expect(show(r.commit, 'docs/sub/b.md')).toBe('# B');
    gitSync(dir, ['fsck', '--strict', '--no-dangling']);
  });

  it('deletes a file; a folder left empty goes with it', async () => {
    const r = await commit([{ op: 'delete', path: 'docs/sub/b.md' }]);
    expect(ls(r.commit)).not.toContain('docs/sub');
    expect(ls(r.commit)).toContain('docs/a.md');
    const all = await commit([{ op: 'delete', path: 'docs/sub/b.md' }, { op: 'delete', path: 'docs/a.md' }]);
    expect(ls(all.commit)).not.toContain('docs');
  });

  it('moves files, keeping the executable bit; a move with new contents too', async () => {
    const r = await commit([
      { op: 'put', path: 'bin/run.sh', from: 'run.sh', content: text('#!/bin/sh\necho hi\n') },
      { op: 'put', path: 'docs/rehber.md', from: 'docs/a.md', content: text('# Rehber\n') },
    ]);
    const tree = ls(r.commit);
    expect(tree).toMatch(/^100755 blob \S+\tbin\/run\.sh$/m);
    expect(tree).not.toMatch(/\trun\.sh$/m);
    expect(tree).not.toContain('docs/a.md');
    expect(show(r.commit, 'docs/rehber.md')).toBe('# Rehber');
  });

  it('refuses what cannot change, without a commit', async () => {
    expect(await fails([{ op: 'delete', path: 'yok.md' }])).toEqual({ error: 'path_not_found', path: 'yok.md' });
    expect(await fails([{ op: 'delete', path: 'yok/a.md' }])).toEqual({ error: 'path_not_found', path: 'yok/a.md' });
    expect(await fails([{ op: 'put', path: 'README.md/x', content: text('') }])).toEqual({ error: 'path_conflict', path: 'README.md/x' });
    expect(await fails([{ op: 'put', path: 'docs', content: text('') }])).toEqual({ error: 'path_conflict', path: 'docs' });
    expect(await fails([{ op: 'delete', path: 'docs' }])).toEqual({ error: 'path_conflict', path: 'docs' });
    expect(await fails([{ op: 'put', path: 'link', content: text('x') }])).toEqual({ error: 'unsupported_entry', path: 'link' });
    expect(await fails([{ op: 'delete', path: 'modul' }])).toEqual({ error: 'unsupported_entry', path: 'modul' });
    expect(await fails([{ op: 'put', path: 'README.md', content: text('x'), create: true }])).toEqual({ error: 'path_exists', path: 'README.md' });
    expect(await fails([{ op: 'put', path: 'README.md', from: 'run.sh', content: text('x') }])).toEqual({ error: 'path_exists', path: 'README.md' });
    expect(await fails([{ op: 'put', path: 'x.md', from: 'yok.md', content: text('x') }])).toEqual({ error: 'path_not_found', path: 'yok.md' });
  });

  it('the same contents are no change', async () => {
    const r = await commit([{ op: 'put', path: 'docs/a.md', content: text('# A\n') }]);
    expect(r.unchanged).toBe(true);
  });

  it('an empty repository gets a first commit without a parent', async () => {
    const r = await commit([{ op: 'put', path: 'README.md', content: text('# İlk\n'), create: true }], null, emptyDir);
    expect(gitSync(emptyDir, ['log', '-1', '--format=%P', r.commit])).toBe('');
    expect(gitSync(emptyDir, ['ls-tree', '-r', '--name-only', r.commit])).toBe('README.md');
  });
});
