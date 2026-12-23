import { RepoContributorsSchema, RepoLanguagesSchema, RepositorySchema } from '@tayyar/shared';
import type { User } from '../src/generated/prisma/client.js';
import { RepoStorage } from '../src/modules/git/repo-storage.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';
import { commitFiles } from './helpers/git-fixture.js';

/** Languages and contributors of the repository home (ADR-079) on real repositories. */
describe('Repository languages and contributors (e2e)', () => {
  let t: TestApp;
  let owner: User;
  let o: ReturnType<typeof as>;

  async function repository(slug: string): Promise<{ base: string; gitDir: string }> {
    const repo = RepositorySchema.parse((await o.post(`/api/v1/repos/${owner.username}`, { slug }).expect(201)).body);
    return { base: `/api/v1/repos/${owner.username}/${slug}`, gitDir: t.app.get(RepoStorage).pathFor(repo.id) };
  }

  beforeAll(async () => {
    t = await createTestApp();
    owner = await createUser(t);
    await t.prisma.namespace.create({ data: { path: owner.username, kind: 'USER', userId: owner.id } });
    o = as(t, await activeSession(t, owner));
  });

  afterAll(async () => {
    await t.close();
  });

  it('an empty repository has neither', async () => {
    const { base } = await repository('bos');
    expect(RepoLanguagesSchema.parse((await o.get(`${base}/languages`).expect(200)).body)).toEqual({ commit: null, languages: [] });
    expect(RepoContributorsSchema.parse((await o.get(`${base}/contributors`).expect(200)).body)).toEqual({ commit: null, total: 0, contributors: [], truncated: false });
  });

  it('counts languages by size and contributors by commit e-mail, linking platform accounts', async () => {
    const { base, gitDir } = await repository('site');
    const deleted = await createUser(t, { status: 'DEACTIVATED' });
    const files = [
      { path: 'index.html', content: 'h'.repeat(300) },
      { path: 'css/site.css', content: 'c'.repeat(100) },
      { path: 'js/app.js', content: 'j'.repeat(600) },
      { path: 'README.md', content: 'r'.repeat(5000) },
      { path: 'node_modules/x/index.js', content: 'v'.repeat(9000) },
    ];
    const me = { name: 'Eski Ad', email: owner.email };
    const firstCommit = commitFiles(gitDir, files, { branch: 'main', author: me });
    let parent = firstCommit;
    parent = commitFiles(gitDir, files, { branch: 'main', parent, author: { name: 'Dış Kişi', email: 'dis@ornek.invalid' } });
    parent = commitFiles(gitDir, files, { branch: 'main', parent, author: { name: 'Yeni Ad', email: owner.email.toUpperCase() } });
    parent = commitFiles(gitDir, files, { branch: 'main', parent, author: { name: 'Silinen', email: deleted.email } });

    const langs = RepoLanguagesSchema.parse((await o.get(`${base}/languages`).expect(200)).body);
    expect(langs.commit).toBe(parent);
    expect(langs.languages).toEqual([
      { name: 'JavaScript', color: '#f1e05a', bytes: 600, percent: 60 },
      { name: 'HTML', color: '#e34c26', bytes: 300, percent: 30 },
      { name: 'CSS', color: '#663399', bytes: 100, percent: 10 },
    ]);

    const people = RepoContributorsSchema.parse((await o.get(`${base}/contributors`).expect(200)).body);
    expect(people).toMatchObject({ commit: parent, total: 3, truncated: false });
    expect(people.contributors).toEqual([
      { name: 'Yeni Ad', user: { username: owner.username, displayName: owner.displayName }, commits: 2 },
      { name: 'Dış Kişi', user: null, commits: 1 },
      { name: 'Silinen', user: null, commits: 1 },
    ]);
    expect(JSON.stringify(people)).not.toContain('@');

    // an older commit by id
    const first = RepoContributorsSchema.parse((await o.get(`${base}/contributors`).query({ ref: firstCommit }).expect(200)).body);
    expect(first.contributors).toEqual([{ name: 'Eski Ad', user: { username: owner.username, displayName: owner.displayName }, commits: 1 }]);
  });

  it('needs read access; an unknown ref is 404', async () => {
    const { base, gitDir } = await repository('gizli');
    commitFiles(gitDir, [{ path: 'a.py', content: 'print(1)\n' }], { branch: 'main' });
    const stranger = as(t, await activeSession(t, await createUser(t)));
    await stranger.get(`${base}/languages`).expect(404);
    await stranger.get(`${base}/contributors`).expect(404);
    expect((await o.get(`${base}/languages`).query({ ref: 'yok' }).expect(404)).body.message).toBe('ref_not_found');
    const py = RepoLanguagesSchema.parse((await o.get(`${base}/languages`).query({ ref: 'main' }).expect(200)).body);
    expect(py.languages.map((l) => l.name)).toEqual(['Python']);
  });
});
