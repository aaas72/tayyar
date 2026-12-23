import { GeneratedNotesSchema, RepositorySchema } from '@tayyar/shared';
import type { User } from '../src/generated/prisma/client.js';
import { RepoStorage } from '../src/modules/git/repo-storage.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';
import { commitFiles, gitSync, tagCommit } from './helpers/git-fixture.js';

/**
 * Release notes draft (PHASE_8 plan P8-05, ADR-044 §7, criterion H6): the
 * previous SemVer tag, pull requests merged in the range (merge commit or
 * direct push), non-merge commits, limits, escaping, permissions.
 *
 * History: c1 (v0.9.0) ← c1b (v1.0.0) ← c2 (v1.1.0-rc.1) ← c3 ← m (merge of c3 and s1); s1's parent is c1b.
 */
describe('release notes (e2e)', () => {
  let t: TestApp;
  let owner: User;
  let ns: string;
  let gitDir: string;
  let repositoryId: string;
  const c: Record<'c1' | 'c1b' | 'c2' | 'c3' | 's1' | 'm', string> = {} as never;
  let s: ReturnType<typeof as>;

  const api = () => `/api/v1/repos/${ns}/notes`;
  const generate = async (body: Record<string, unknown>, status = 200) => (await s.post(`${api()}/releases/generate-notes`, body).expect(status)).body;

  beforeAll(async () => {
    t = await createTestApp();
    owner = await createUser(t);
    ns = owner.username;
    await t.prisma.namespace.create({ data: { path: ns, kind: 'USER', userId: owner.id } });
    s = as(t, await activeSession(t, owner));
    const repo = RepositorySchema.parse((await s.post(`/api/v1/repos/${ns}`, { slug: 'notes' }).expect(201)).body);
    repositoryId = repo.id;
    gitDir = t.app.get(RepoStorage).pathFor(repo.id);
    c.c1 = commitFiles(gitDir, [{ path: 'a', content: '1' }], { branch: 'main', message: 'Başlangıç' });
    c.c1b = commitFiles(gitDir, [{ path: 'a', content: '1b' }], { branch: 'main', message: 'Sürüm bir', parent: c.c1 });
    c.c2 = commitFiles(gitDir, [{ path: 'a', content: '2' }], { branch: 'main', message: 'İkinci <b>kalın</b>', parent: c.c1b });
    c.c3 = commitFiles(gitDir, [{ path: 'a', content: '3' }], { branch: 'main', message: 'Üçüncü', parent: c.c2 });
    c.s1 = commitFiles(gitDir, [{ path: 'b', content: 's' }], { branch: 'side', message: 'Yan dal', parent: c.c1b });
    const tree = gitSync(gitDir, ['rev-parse', `${c.c3}^{tree}`]);
    c.m = gitSync(gitDir, ['commit-tree', '-p', c.c3, '-p', c.s1, '-m', 'Merge side', tree]);
    gitSync(gitDir, ['update-ref', 'refs/heads/main', c.m]);
    tagCommit(gitDir, 'v0.9.0', c.c1, true);
    tagCommit(gitDir, 'v1.0.0', c.c1b, true);
    tagCommit(gitDir, 'v1.1.0-rc.1', c.c2, false);
    tagCommit(gitDir, 'nightly', c.c3, false);

    const merged = (number: number, title: string, extra: Record<string, unknown>) =>
      t.prisma.pullRequest.create({
        data: {
          repositoryId,
          number,
          title,
          authorId: owner.id,
          sourceBranch: `f${number}`,
          targetBranch: 'main',
          headSha: c.c1,
          baseSha: c.c1,
          state: 'MERGED',
          mergedAt: new Date(),
          mergedById: owner.id,
          closedAt: new Date(),
          ...extra,
        },
      });
    await merged(1, 'Eski PR', { mergeCommitSha: c.c1b, mergeMethod: 'MERGE' });
    await merged(2, 'Squash [link](javascript:alert(1))', { mergeCommitSha: c.c2, mergeMethod: 'SQUASH', headSha: c.c2 });
    await merged(3, 'Doğrudan push', { headSha: c.s1 });
    await merged(5, 'Merge commit ile', { mergeCommitSha: c.m, mergeMethod: 'MERGE', headSha: c.s1 });
    await t.prisma.pullRequest.create({
      data: { repositoryId, number: 4, title: 'Kapalı PR', authorId: owner.id, sourceBranch: 'f4', targetBranch: 'main', headSha: c.c3, baseSha: c.c1, state: 'CLOSED', closedAt: new Date() },
    });
  });

  afterAll(async () => {
    await t.close();
  });

  it('starts at the previous stable tag; lists merged pull requests in the range and non-merge commits', async () => {
    const notes = GeneratedNotesSchema.parse(await generate({ tagName: 'v1.1.0', target: 'main' }));
    expect(notes).toMatchObject({ previousTag: 'v1.0.0', commitCount: 3, pullRequestCount: 3, truncated: false });
    expect(notes.markdown).toContain('(#2)');
    expect(notes.markdown).toContain('(#3)');
    expect(notes.markdown).toContain('(#5)');
    expect(notes.markdown).not.toContain('(#1)');
    expect(notes.markdown).not.toContain('(#4)');
    for (const oid of [c.c2, c.c3, c.s1]) expect(notes.markdown).toContain(`\`${oid.slice(0, 7)}\``);
    expect(notes.markdown).not.toContain(c.m.slice(0, 7));
    expect(notes.markdown).not.toContain(c.c1b.slice(0, 7));
    expect(notes.markdown).toContain('**Karşılaştırma:** `v1.0.0...v1.1.0`');
    // user text is escaped
    expect(notes.markdown).toContain('Squash \\[link\\]\\(javascript:alert\\(1\\)\\)');
    expect(notes.markdown).toContain('İkinci \\<b\\>kalın\\</b\\>');
  });

  it('a pre-release starts at the previous pre-release; an explicit previous tag wins', async () => {
    expect(GeneratedNotesSchema.parse(await generate({ tagName: 'v1.1.0-rc.2', target: 'main' })).previousTag).toBe('v1.1.0-rc.1');
    const fromOld = GeneratedNotesSchema.parse(await generate({ tagName: 'v1.1.0', target: 'main', previousTag: 'v0.9.0' }));
    expect(fromOld).toMatchObject({ previousTag: 'v0.9.0', commitCount: 4, pullRequestCount: 4 });
    expect((await generate({ tagName: 'v1.1.0', target: 'main', previousTag: 'v0.1.0' }, 404)).message).toBe('tag_not_found');
    expect(GeneratedNotesSchema.parse(await generate({ tagName: 'v1.1.0', target: 'main', previousTag: 'nightly' })).commitCount).toBe(1);
  });

  it('the first version lists everything; an existing tag or a draft gives the commit', async () => {
    const first = GeneratedNotesSchema.parse(await generate({ tagName: 'v0.1.0', target: c.c1b }));
    expect(first).toMatchObject({ previousTag: null, commitCount: 2 });
    expect(first.markdown).toContain('**İlk sürüm:** `v0.1.0`');
    // the tag v1.0.0 exists: its commit is used, the range from v0.9.0 is one commit
    expect(GeneratedNotesSchema.parse(await generate({ tagName: 'v1.0.0' }))).toMatchObject({ previousTag: 'v0.9.0', commitCount: 1, pullRequestCount: 1 });
    expect((await generate({ tagName: 'v9.0.0' }, 422)).message).toBe('target_required');
    expect((await generate({ tagName: 'v9.0.0', target: 'nope' }, 404)).message).toBe('ref_not_found');
    await s.post(`${api()}/releases`, { tagName: 'v9.0.0', target: c.c3, title: 'Taslak', draft: true }).expect(201);
    expect(GeneratedNotesSchema.parse(await generate({ tagName: 'v9.0.0' }))).toMatchObject({ previousTag: 'v1.0.0', commitCount: 2 });
    await generate({ tagName: '9.0.0', target: 'main' }, 400);
  });

  it('cuts long ranges and says so', async () => {
    const lines: string[] = [];
    for (let i = 1; i <= 260; i++) {
      lines.push('commit refs/heads/many', `committer Bulk <bulk@example.invalid> ${1_700_000_000 + i} +0000`, `data ${`many ${i}`.length}`, `many ${i}`);
      if (i === 1) lines.push(`from ${c.c1b}`);
      lines.push(`M 100644 inline n`, `data ${String(i).length}`, String(i), '');
    }
    gitSync(gitDir, ['fast-import', '--quiet'], `${lines.join('\n')}\n`);
    const notes = GeneratedNotesSchema.parse(await generate({ tagName: 'v2.0.0', target: 'many' }));
    expect(notes).toMatchObject({ previousTag: 'v1.0.0', commitCount: 260, truncated: true });
    expect(notes.markdown.match(/^- `/gm)).toHaveLength(250);
    expect(notes.markdown).toContain('_Liste kısaltıldı');
  });

  it('needs release.manage', async () => {
    const os = s;
    for (const role of ['DEVELOPER', 'REPORTER'] as const) {
      const user = await createUser(t);
      await os.post(`${api()}/collaborators`, { username: user.username, role }).expect(201);
      await as(t, await activeSession(t, user)).post(`${api()}/releases/generate-notes`, { tagName: 'v1.1.0', target: 'main' }).expect(403);
    }
    const stranger = as(t, await activeSession(t, await createUser(t)));
    await stranger.post(`${api()}/releases/generate-notes`, { tagName: 'v1.1.0', target: 'main' }).expect(404);
  });
});
