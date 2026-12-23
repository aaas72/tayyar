import { CommitDetailSchema, CommitListSchema, CompareSchema, DIFF_LIMITS, HISTORY_PAGE_SIZE, RepositorySchema, type DiffFile } from '@tayyar/shared';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import type { User } from '../src/generated/prisma/client.js';
import { RepoStorage } from '../src/modules/git/repo-storage.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';
import { commitFiles, gitSync, type FixtureFile } from './helpers/git-fixture.js';

/**
 * History, commit detail, diff and compare (PHASE_5 plan E11, ADR-040 §12)
 * on real repositories: paging with a path filter, adds/deletes/renames/
 * binaries, the limits, and no diff driver from .gitattributes.
 */
describe('History and diff (e2e)', () => {
  let t: TestApp;
  let owner: User;
  let ns: string;
  let o: ReturnType<typeof as>;

  const session = async (user: User) => as(t, await activeSession(t, user));

  /** An empty repository and its directory. */
  async function repository(slug: string): Promise<{ base: string; gitDir: string }> {
    const repo = RepositorySchema.parse((await o.post(`/api/v1/repos/${ns}`, { slug }).expect(201)).body);
    return { base: `/api/v1/repos/${ns}/${slug}`, gitDir: t.app.get(RepoStorage).pathFor(repo.id) };
  }

  beforeAll(async () => {
    t = await createTestApp();
    owner = await createUser(t);
    ns = owner.username;
    await t.prisma.namespace.create({ data: { path: ns, kind: 'USER', userId: owner.id } });
    o = await session(owner);
  });

  afterAll(async () => {
    await t.close();
  });

  describe('history', () => {
    let base: string;
    let gitDir: string;
    const commits: string[] = [];

    beforeAll(async () => {
      ({ base, gitDir } = await repository('history'));
      let parent: string | undefined;
      for (let i = 0; i < HISTORY_PAGE_SIZE + 10; i++) {
        const files: FixtureFile[] = [{ path: 'counter.txt', content: `${i}\n` }];
        // docs/ changes in every 10th commit only
        files.push({ path: 'docs/guide.md', content: `v${Math.floor(i / 10)}\n` });
        parent = commitFiles(gitDir, files, { branch: 'main', parent, message: `Commit ${i}` });
        commits.unshift(parent);
      }
    }, 60_000); // builds a repository with many commits through git

    it('pages 50 commits at a time, newest first; the cursor stays on the original tip', async () => {
      const first = CommitListSchema.parse((await o.get(`${base}/commits`).expect(200)).body);
      expect(first.ref).toBe('main');
      expect(first.commits.map((c) => c.oid)).toEqual(commits.slice(0, HISTORY_PAGE_SIZE));
      expect(first.commits[0]).toMatchObject({ subject: `Commit ${HISTORY_PAGE_SIZE + 9}`, parents: [commits[1]] });
      expect(first.nextCursor).not.toBeNull();

      // the branch moves on; the next page continues where the first one was
      commitFiles(gitDir, [{ path: 'counter.txt', content: 'new' }], { branch: 'main', parent: commits[0], message: 'later' });
      const second = CommitListSchema.parse((await o.get(`${base}/commits`).query({ cursor: first.nextCursor }).expect(200)).body);
      expect(second.commits.map((c) => c.oid)).toEqual(commits.slice(HISTORY_PAGE_SIZE));
      expect(second.nextCursor).toBeNull();
    });

    it('filters by path and by ref', async () => {
      const docs = CommitListSchema.parse((await o.get(`${base}/commits`).query({ path: 'docs/guide.md', ref: commits[0] }).expect(200)).body);
      expect(docs.commits.map((c) => c.subject)).toEqual(['Commit 50', 'Commit 40', 'Commit 30', 'Commit 20', 'Commit 10', 'Commit 0']);
      const none = CommitListSchema.parse((await o.get(`${base}/commits`).query({ path: 'nope' }).expect(200)).body);
      expect(none.commits).toEqual([]);
      // literal pathspec: magic is not interpreted
      expect(CommitListSchema.parse((await o.get(`${base}/commits`).query({ path: ':(glob)**' }).expect(200)).body).commits).toEqual([]);
    });

    it('refuses bad refs, paths and cursors', async () => {
      expect((await o.get(`${base}/commits`).query({ ref: 'missing' }).expect(404)).body.message).toBe('ref_not_found');
      for (const query of [{ ref: 'main~1' }, { ref: '--all' }, { path: '../x' }, { path: '/etc' }, { cursor: 'x'.repeat(201) }, { extra: '1' }]) {
        await o.get(`${base}/commits`).query(query).expect(400);
      }
      for (const cursor of ['abc', Buffer.from(`${'f'.repeat(40)}.50`).toString('base64url'), Buffer.from(`${commits[0]}.99999999`).toString('base64url')]) {
        expect((await o.get(`${base}/commits`).query({ cursor }).expect(400)).body.message).toBe('invalid_cursor');
      }
    });
  });

  describe('commit detail', () => {
    let base: string;
    let gitDir: string;
    let root: string;
    let second: string;

    beforeAll(async () => {
      ({ base, gitDir } = await repository('detail'));
      root = commitFiles(
        gitDir,
        [
          { path: 'a.txt', content: 'one\ntwo\nthree\n' },
          { path: 'old.txt', content: 'keep\nthis\nfile\nfor\nrename\n' },
          { path: 'gone.txt', content: 'bye\n' },
          { path: 'bin.dat', content: '\0\x01\x02' },
        ],
        { branch: 'main', message: 'root' },
      );
      second = commitFiles(
        gitDir,
        [
          { path: 'a.txt', content: 'one\n<script>alert(1)</script>\nthree\n' },
          { path: 'new.txt', content: 'keep\nthis\nfile\nfor\nrename\n' },
          { path: 'bin.dat', content: '\0\x01\x03' },
          { path: 'added.txt', content: 'hi\n' },
        ],
        { branch: 'main', parent: root, message: 'Second <b>commit</b>\n\nBody line 1\nBody line 2' },
      );
    });

    it('shows adds, deletes, renames and binaries against the parent', async () => {
      const detail = CommitDetailSchema.parse((await o.get(`${base}/commits/${second}`).expect(200)).body);
      expect(detail.commit).toMatchObject({ oid: second, parents: [root], subject: 'Second <b>commit</b>', message: 'Second <b>commit</b>\n\nBody line 1\nBody line 2' });
      const files: Record<string, DiffFile> = Object.fromEntries(detail.diff.files.map((f) => [f.newPath ?? f.oldPath ?? '', f]));
      expect(files['a.txt']).toMatchObject({ status: 'modified', additions: 1, deletions: 1 });
      expect(files['a.txt']!.hunks[0]!.lines.find((l) => l.kind === 'add')).toEqual({ kind: 'add', oldLine: null, newLine: 2, text: '<script>alert(1)</script>' });
      expect(files['new.txt']).toMatchObject({ status: 'renamed', oldPath: 'old.txt', similarity: 100 });
      expect(files['gone.txt']).toMatchObject({ status: 'deleted', newPath: null, deletions: 1 });
      expect(files['added.txt']).toMatchObject({ status: 'added', oldPath: null, additions: 1 });
      expect(files['bin.dat']).toMatchObject({ binary: true, collapsed: 'binary', hunks: [] });
      expect(detail.diff).toMatchObject({ fileCount: 5, truncated: false });
    });

    it('shows a root commit as all added; accepts abbreviated ids', async () => {
      const detail = CommitDetailSchema.parse((await o.get(`${base}/commits/${root.slice(0, 7)}`).expect(200)).body);
      expect(detail.commit.oid).toBe(root);
      expect(detail.diff.files.every((f) => f.status === 'added')).toBe(true);
    });

    it('refuses unknown and malformed ids; a branch that looks like hex is not an id', async () => {
      expect((await o.get(`${base}/commits/${'0'.repeat(40)}`).expect(404)).body.message).toBe('commit_not_found');
      for (const id of ['main', 'ABCDEF1', '123456', 'abc..def', `${second}~1`]) await o.get(`${base}/commits/${encodeURIComponent(id)}`).expect(400);
      gitSync(gitDir, ['update-ref', 'refs/heads/deadbeef', root]);
      await o.get(`${base}/commits/deadbeef`).expect(404);
    });

    it('never runs a diff driver or textconv from .gitattributes (E11)', async () => {
      const marker = join(t.gitRoot, 'tmp', 'textconv-ran');
      gitSync(gitDir, ['config', 'diff.evil.textconv', `touch ${marker}; cat`]);
      gitSync(gitDir, ['config', 'diff.evil.command', `touch ${marker}`]);
      mkdirSync(join(gitDir, 'info'), { recursive: true });
      writeFileSync(join(gitDir, 'info', 'attributes'), '* diff=evil\n');
      const evil = commitFiles(
        gitDir,
        [
          { path: '.gitattributes', content: '* diff=evil\n' },
          { path: 'x.txt', content: 'plain\n' },
        ],
        { branch: 'evil', parent: second, message: 'attributes' },
      );
      gitSync(gitDir, ['symbolic-ref', 'HEAD', 'refs/heads/evil']);
      try {
        const detail = CommitDetailSchema.parse((await o.get(`${base}/commits/${evil}`).expect(200)).body);
        expect(detail.diff.files.find((f) => f.newPath === 'x.txt')!.hunks[0]!.lines.map((l) => l.text)).toContain('plain');
        const compare = CompareSchema.parse((await o.get(`${base}/compare`).query({ base: 'main', head: 'evil' }).expect(200)).body);
        expect(compare.diff!.fileCount).toBeGreaterThan(0);
        expect(existsSync(marker)).toBe(false);
      } finally {
        gitSync(gitDir, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
        writeFileSync(join(gitDir, 'info', 'attributes'), '');
      }
    });
  });

  describe('compare', () => {
    let base: string;
    let gitDir: string;
    let fork: string;

    beforeAll(async () => {
      ({ base, gitDir } = await repository('compare'));
      fork = commitFiles(gitDir, [{ path: 'f.txt', content: 'base\n' }], { branch: 'main', message: 'base' });
      let head = fork;
      for (let i = 1; i <= 3; i++) head = commitFiles(gitDir, [{ path: 'f.txt', content: `base\nfeature ${i}\n` }], { branch: 'feature', parent: head, message: `feature ${i}` });
      commitFiles(gitDir, [{ path: 'f.txt', content: 'base\n' }, { path: 'm.txt', content: 'main moved\n' }], { branch: 'main', parent: fork, message: 'main 1' });
      commitFiles(gitDir, [{ path: 'u.txt', content: 'unrelated\n' }], { branch: 'orphan', message: 'orphan' });
    });

    it('counts ahead/behind, lists head-only commits oldest first, diffs from the merge base', async () => {
      const c = CompareSchema.parse((await o.get(`${base}/compare`).query({ base: 'main', head: 'feature' }).expect(200)).body);
      expect(c).toMatchObject({ mergeBase: fork, ahead: 3, behind: 1 });
      expect(c.commits.map((x) => x.subject)).toEqual(['feature 1', 'feature 2', 'feature 3']);
      // three-dot: main's own change (m.txt) is not part of the diff
      expect(c.diff!.files.map((f) => f.newPath)).toEqual(['f.txt']);
      expect(c.diff!.files[0]).toMatchObject({ additions: 1, deletions: 0 });

      const reverse = CompareSchema.parse((await o.get(`${base}/compare`).query({ base: 'feature', head: 'main' }).expect(200)).body);
      expect(reverse).toMatchObject({ ahead: 1, behind: 3 });
      const same = CompareSchema.parse((await o.get(`${base}/compare`).query({ base: 'main', head: 'main' }).expect(200)).body);
      expect(same).toMatchObject({ ahead: 0, behind: 0, commits: [] });
      expect(same.diff!.files).toEqual([]);
    });

    it('unrelated histories have no merge base and no diff', async () => {
      const c = CompareSchema.parse((await o.get(`${base}/compare`).query({ base: 'main', head: 'orphan' }).expect(200)).body);
      expect(c).toMatchObject({ mergeBase: null, diff: null, ahead: 1, behind: 2 });
    });

    it('refuses unknown and invalid refs', async () => {
      expect((await o.get(`${base}/compare`).query({ base: 'nope', head: 'main' }).expect(404)).body.message).toBe('base_not_found');
      expect((await o.get(`${base}/compare`).query({ base: 'main', head: 'nope' }).expect(404)).body.message).toBe('head_not_found');
      await o.get(`${base}/compare`).query({ base: 'main..feature', head: 'main' }).expect(400);
      await o.get(`${base}/compare`).query({ base: 'main' }).expect(400);
    });
  });

  describe('limits (ADR-040 §12)', () => {
    it('lists at most 300 files, renders at most 5000 lines, falls back to a summary past 2 MiB', async () => {
      const { base, gitDir } = await repository('limits');
      const root = commitFiles(gitDir, [{ path: 'seed', content: 'x' }], { branch: 'main', message: 'seed' });

      const many = Array.from({ length: DIFF_LIMITS.files + 20 }, (_, i) => ({ path: `many/f${String(i).padStart(3, '0')}.txt`, content: `${i}\n` }));
      const wide = commitFiles(gitDir, [{ path: 'seed', content: 'x' }, ...many], { branch: 'wide', parent: root, message: 'wide' });
      const w = CommitDetailSchema.parse((await o.get(`${base}/commits/${wide}`).expect(200)).body).diff;
      expect(w).toMatchObject({ fileCount: DIFF_LIMITS.files + 20, truncated: true, additions: DIFF_LIMITS.files + 20 });
      expect(w.files).toHaveLength(DIFF_LIMITS.files);

      const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`).join('\n') + '\n';
      const long = commitFiles(
        gitDir,
        [{ path: 'seed', content: 'x' }, { path: 'a.txt', content: lines(3000) }, { path: 'b.txt', content: lines(3000) }, { path: 'c.txt', content: 'small\n' }],
        { branch: 'long', parent: root, message: 'long' },
      );
      const l = CommitDetailSchema.parse((await o.get(`${base}/commits/${long}`).expect(200)).body).diff;
      expect(l.files.map((f) => [f.newPath, f.collapsed])).toEqual([
        ['a.txt', null],
        ['b.txt', 'too_many_lines'],
        ['c.txt', 'too_many_lines'],
      ]);
      expect(l.files[1]).toMatchObject({ additions: 3000, hunks: [] });

      const big = 'y'.repeat(1023) + '\n';
      const huge = commitFiles(gitDir, [{ path: 'seed', content: 'x' }, { path: 'big.txt', content: big.repeat(2200) }], { branch: 'huge', parent: root, message: 'huge' });
      const h = CommitDetailSchema.parse((await o.get(`${base}/commits/${huge}`).expect(200)).body).diff;
      expect(h.files).toEqual([expect.objectContaining({ newPath: 'big.txt', collapsed: 'too_large', additions: 2200, hunks: [] })]);
    }, 60_000);
  });

  it('needs repository.read; api:read PATs work; strangers see nothing', async () => {
    const { base } = await repository('access');
    const token = (await o.post('/api/v1/auth/tokens', { name: 'r', scopes: ['api:read'], expiresInDays: 1 }).expect(201)).body.token as string;
    await request(t.http).get(`${base}/compare`).query({ base: 'main', head: 'main' }).set('Authorization', `Bearer ${token}`).expect(404);
    const stranger = await session(await createUser(t));
    for (const path of ['commits', `commits/${'a'.repeat(40)}`, 'compare?base=main&head=main']) await stranger.get(`${base}/${path}`).expect(404);
    expect((await o.get(`${base}/commits`).expect(404)).body.message).toBe('ref_not_found');
  });
});
