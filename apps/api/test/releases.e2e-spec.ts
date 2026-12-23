import { ReleaseListSchema, ReleaseSchema, RepositorySchema } from '@tayyar/shared';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import type { User } from '../src/generated/prisma/client.js';
import { RepoStorage } from '../src/modules/git/repo-storage.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';
import { commitFiles, gitSync, tagCommit } from './helpers/git-fixture.js';

/**
 * Releases (PHASE_8 plan P8-04, ADR-044 §4-6, criteria H4-H5): SemVer,
 * drafts only for release.manage holders, tag created on publishing or an
 * existing tag bound, editing rules, deletion keeps the tag, "latest",
 * permissions, audit.
 */
describe('releases (e2e)', () => {
  let t: TestApp;
  let owner: User;
  let ns: string;
  let gitDir: string;
  let repositoryId: string;
  let main: string;
  let feature: string;
  const people: Record<'owner' | 'maintainer' | 'developer' | 'reporter', { user: User; s: ReturnType<typeof as> }> = {} as never;

  const api = () => `/api/v1/repos/${ns}/rel`;
  const m = () => people.maintainer.s;
  const tagObject = (name: string): string | null => {
    try {
      return gitSync(gitDir, ['rev-parse', '--verify', '--quiet', `refs/tags/${name}`]);
    } catch {
      return null;
    }
  };
  const create = async (body: Record<string, unknown>, status = 201) => (await m().post(`${api()}/releases`, body).expect(status)).body;

  beforeAll(async () => {
    t = await createTestApp();
    owner = await createUser(t);
    ns = owner.username;
    await t.prisma.namespace.create({ data: { path: ns, kind: 'USER', userId: owner.id } });
    const os = as(t, await activeSession(t, owner));
    const repo = RepositorySchema.parse((await os.post(`/api/v1/repos/${ns}`, { slug: 'rel' }).expect(201)).body);
    repositoryId = repo.id;
    gitDir = t.app.get(RepoStorage).pathFor(repo.id);
    main = commitFiles(gitDir, [{ path: 'a.txt', content: 'a\n' }], { branch: 'main', message: 'first' });
    feature = commitFiles(gitDir, [{ path: 'a.txt', content: 'b\n' }], { branch: 'feature', message: 'second', parent: main });
    await t.prisma.repository.update({ where: { id: repositoryId }, data: { isEmpty: false } });
    for (const [key, role] of [
      ['owner', null],
      ['maintainer', 'MAINTAINER'],
      ['developer', 'DEVELOPER'],
      ['reporter', 'REPORTER'],
    ] as const) {
      const user = key === 'owner' ? owner : await createUser(t);
      if (role) await os.post(`${api()}/collaborators`, { username: user.username, role }).expect(201);
      people[key] = { user, s: key === 'owner' ? os : as(t, await activeSession(t, user)) };
    }
  });

  afterAll(async () => {
    await t.close();
  });

  afterEach(async () => {
    await t.prisma.release.deleteMany({ where: { repositoryId } });
    for (const name of gitSync(gitDir, ['for-each-ref', '--format=%(refname)', 'refs/tags']).split('\n').filter(Boolean)) {
      gitSync(gitDir, ['update-ref', '-d', name]);
    }
  });

  it('publishing a new version writes an annotated tag on the target as the user; audit has created and published', async () => {
    const rel = ReleaseSchema.parse(await create({ tagName: 'v1.0.0', target: 'main', title: 'Birinci sürüm', notes: '## Notlar' }));
    expect(rel).toMatchObject({ tagName: 'v1.0.0', targetOid: main, title: 'Birinci sürüm', notes: '## Notlar', draft: false, prerelease: false, latest: true, tagExists: true });
    expect(rel.author.username).toBe(people.maintainer.user.username);
    expect(rel.publishedAt).not.toBeNull();
    expect(gitSync(gitDir, ['cat-file', '-t', 'refs/tags/v1.0.0'])).toBe('tag');
    const object = gitSync(gitDir, ['cat-file', '-p', 'refs/tags/v1.0.0']);
    expect(object).toContain(`tagger ${people.maintainer.user.displayName} <${people.maintainer.user.email}>`);
    expect(object).toContain('Birinci sürüm');
    expect(gitSync(gitDir, ['rev-parse', 'refs/tags/v1.0.0^{commit}'])).toBe(main);
    const actions = await t.prisma.auditLog.findMany({ where: { repositoryId, action: { startsWith: 'release.' } }, orderBy: { seq: 'asc' } });
    expect(actions.map((a) => a.action)).toEqual(['release.created', 'release.published']);
    expect(actions[0]!.targetType).toBe('release');
    expect(actions[0]!.metadata).toMatchObject({ tag: 'v1.0.0', draft: false, prerelease: false });
    expect(JSON.stringify(actions.map((a) => a.metadata))).not.toContain('Birinci sürüm');
  });

  it('a draft stays hidden from readers and creates no tag; publishing creates it', async () => {
    const draft = ReleaseSchema.parse(await create({ tagName: 'v2.0.0-rc.1', target: 'feature', title: 'Aday', draft: true }));
    expect(draft).toMatchObject({ draft: true, prerelease: true, tagExists: false, targetOid: feature, publishedAt: null, latest: false });
    expect(tagObject('v2.0.0-rc.1')).toBeNull();
    await people.reporter.s.get(`${api()}/releases/v2.0.0-rc.1`).expect(404);
    expect(ReleaseListSchema.parse((await people.reporter.s.get(`${api()}/releases`).expect(200)).body)).toMatchObject({ items: [], total: 0, canManage: false });
    expect(ReleaseListSchema.parse((await people.developer.s.get(`${api()}/releases`).expect(200)).body).total).toBe(0);
    expect(ReleaseListSchema.parse((await m().get(`${api()}/releases`).expect(200)).body)).toMatchObject({ total: 1, canManage: true, items: [{ tagName: 'v2.0.0-rc.1', draft: true }] });

    const published = ReleaseSchema.parse((await m().post(`${api()}/releases/v2.0.0-rc.1/publish`).expect(200)).body);
    expect(published).toMatchObject({ draft: false, tagExists: true, targetOid: feature, prerelease: true, latest: false });
    expect(gitSync(gitDir, ['rev-parse', 'refs/tags/v2.0.0-rc.1^{commit}'])).toBe(feature);
    await people.reporter.s.get(`${api()}/releases/v2.0.0-rc.1`).expect(200);
    expect((await m().post(`${api()}/releases/v2.0.0-rc.1/publish`).expect(409)).body.message).toBe('already_published');
  });

  it('binds to an existing tag; the target must match it; a missing tag needs a target', async () => {
    tagCommit(gitDir, 'v1.1.0', feature, true);
    const object = tagObject('v1.1.0');
    expect((await create({ tagName: 'v1.1.0', target: 'main', title: 'x' }, 422)).message).toBe('target_mismatch');
    const bound = ReleaseSchema.parse(await create({ tagName: 'v1.1.0', target: 'feature', title: 'Mevcut tag' }));
    expect(bound).toMatchObject({ targetOid: feature, tagExists: true });
    expect(tagObject('v1.1.0')).toBe(object);
    expect((await create({ tagName: 'v1.2.0', title: 'x' }, 422)).message).toBe('target_required');
    expect((await create({ tagName: 'v1.2.0', target: 'nope', title: 'x' }, 404)).message).toBe('ref_not_found');
    expect((await create({ tagName: 'v1.1.0', title: 'again' }, 409)).message).toBe('release_exists');
    for (const tagName of ['1.0.0', 'v1.0', 'v01.0.0', 'v1.0.0-', 'latest']) await create({ tagName, target: 'main', title: 'x' }, 400);
    await create({ tagName: 'v1.3.0', target: 'main', title: '' }, 400);
    await create({ tagName: 'v1.3.0', target: 'main', title: 'x', notes: 'x'.repeat(65_537) }, 400);
  });

  it('a draft whose tag was pushed meanwhile binds to that tag on publishing', async () => {
    await create({ tagName: 'v3.0.0', target: 'main', title: 'Taslak', draft: true });
    tagCommit(gitDir, 'v3.0.0', feature, false);
    const published = ReleaseSchema.parse((await m().post(`${api()}/releases/v3.0.0/publish`).expect(200)).body);
    expect(published).toMatchObject({ targetOid: feature, tagExists: true });
    expect((await t.prisma.release.findFirstOrThrow({ where: { repositoryId, tagName: 'v3.0.0' } })).targetSha).toBe(feature);
  });

  it('drafts change everything; published releases only title, notes and pre-release; audit has field names only', async () => {
    await create({ tagName: 'v4.0.0-beta', target: 'main', title: 'Beta', draft: true });
    const moved = ReleaseSchema.parse((await m().patch(`${api()}/releases/v4.0.0-beta`, { tagName: 'v4.0.0', target: 'feature', notes: 'gizli not' }).expect(200)).body);
    expect(moved).toMatchObject({ tagName: 'v4.0.0', targetOid: feature, notes: 'gizli not', prerelease: true });
    await m().get(`${api()}/releases/v4.0.0-beta`).expect(404);
    const stable = ReleaseSchema.parse((await m().patch(`${api()}/releases/v4.0.0`, { prerelease: false }).expect(200)).body);
    expect(stable.prerelease).toBe(false);
    // a pre-release version cannot be marked stable
    await create({ tagName: 'v5.0.0-rc.1', target: 'main', title: 'RC', draft: true });
    expect(ReleaseSchema.parse((await m().patch(`${api()}/releases/v5.0.0-rc.1`, { prerelease: false }).expect(200)).body).prerelease).toBe(true);
    expect((await m().patch(`${api()}/releases/v5.0.0-rc.1`, { tagName: 'v4.0.0' }).expect(409)).body.message).toBe('release_exists');

    await m().post(`${api()}/releases/v4.0.0/publish`).expect(200);
    expect((await m().patch(`${api()}/releases/v4.0.0`, { tagName: 'v4.0.1' }).expect(422)).body.message).toBe('release_published');
    expect((await m().patch(`${api()}/releases/v4.0.0`, { target: 'main' }).expect(422)).body.message).toBe('release_published');
    const edited = ReleaseSchema.parse((await m().patch(`${api()}/releases/v4.0.0`, { title: 'Dört', notes: 'yeni not', prerelease: true }).expect(200)).body);
    expect(edited).toMatchObject({ title: 'Dört', notes: 'yeni not', prerelease: true, targetOid: feature });
    await m().patch(`${api()}/releases/v4.0.0`, {}).expect(400);
    const updates = await t.prisma.auditLog.findMany({ where: { repositoryId, action: 'release.updated' }, orderBy: { seq: 'asc' } });
    expect(updates[0]!.metadata).toMatchObject({ tag: 'v4.0.0', previousTag: 'v4.0.0-beta', fields: ['tagName', 'targetSha', 'notes'] });
    expect(JSON.stringify(updates.map((a) => a.metadata))).not.toContain('gizli not');
  });

  it('"latest" is the highest published stable version by SemVer', async () => {
    for (const tagName of ['v1.9.0', 'v1.10.0', 'v1.2.0']) await create({ tagName, target: 'main', title: tagName });
    await create({ tagName: 'v2.0.0-rc.1', target: 'main', title: 'rc' });
    await create({ tagName: 'v3.0.0', target: 'main', title: 'taslak', draft: true });
    const latest = async () => ReleaseListSchema.parse((await people.reporter.s.get(`${api()}/releases`).expect(200)).body).items.filter((r) => r.latest).map((r) => r.tagName);
    expect(await latest()).toEqual(['v1.10.0']);
    expect(ReleaseListSchema.parse((await people.reporter.s.get(`${api()}/releases?page=2`).expect(200)).body)).toMatchObject({ items: [], latest: { tagName: 'v1.10.0' } });
    await m().patch(`${api()}/releases/v1.10.0`, { prerelease: true }).expect(200);
    expect(await latest()).toEqual(['v1.9.0']);
    const list = ReleaseListSchema.parse((await m().get(`${api()}/releases`).expect(200)).body);
    expect(list.items[0]).toMatchObject({ tagName: 'v3.0.0', draft: true });
    expect(list.total).toBe(5);
  });

  it('deleting a release keeps its tag and is audited', async () => {
    await create({ tagName: 'v6.0.0', target: 'main', title: 'Altı' });
    const object = tagObject('v6.0.0');
    await m().delete(`${api()}/releases/v6.0.0`).expect(204);
    expect(tagObject('v6.0.0')).toBe(object);
    await m().get(`${api()}/releases/v6.0.0`).expect(404);
    await m().delete(`${api()}/releases/v6.0.0`).expect(404);
    const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { repositoryId, action: 'release.deleted' } });
    expect(audit.metadata).toMatchObject({ tag: 'v6.0.0', draft: false });
  });

  it('only release.manage holders write; ADMIN gets no override; strangers see nothing; PATs follow scopes', async () => {
    await create({ tagName: 'v7.0.0', target: 'main', title: 'Yedi' });
    await people.developer.s.post(`${api()}/releases`, { tagName: 'v7.1.0', target: 'main', title: 'x' }).expect(403);
    await people.reporter.s.patch(`${api()}/releases/v7.0.0`, { title: 'x' }).expect(403);
    await people.developer.s.delete(`${api()}/releases/v7.0.0`).expect(403);
    await people.developer.s.post(`${api()}/releases/v7.0.0/publish`).expect(403);
    const admin = as(t, await activeSession(t, await createUser(t, { role: 'ADMIN' })));
    await admin.get(`${api()}/releases/v7.0.0`).expect(200);
    await admin.post(`${api()}/releases`, { tagName: 'v7.1.0', target: 'main', title: 'x', reason: 'acil' }).expect(403);
    await admin.post(`${api()}/releases`, { tagName: 'v7.1.0', target: 'main', title: 'x' }).expect(403);
    const stranger = as(t, await activeSession(t, await createUser(t)));
    await stranger.get(`${api()}/releases`).expect(404);
    await stranger.get(`${api()}/releases/v7.0.0`).expect(404);
    const pat = async (scopes: string[]) => (await people.owner.s.post('/api/v1/auth/tokens', { name: `r-${scopes.join()}`, scopes, expiresInDays: 1 }).expect(201)).body.token as string;
    const read = await pat(['api:read']);
    const write = await pat(['api:read', 'api:write']);
    await request(t.http).get(`${api()}/releases/v7.0.0`).set('Authorization', `Bearer ${read}`).expect(200);
    await request(t.http).patch(`${api()}/releases/v7.0.0`).set('Authorization', `Bearer ${read}`).send({ title: 'x' }).expect(403);
    await request(t.http).patch(`${api()}/releases/v7.0.0`).set('Authorization', `Bearer ${write}`).send({ title: 'PAT ile' }).expect(200);
  });

  it('a write freeze refuses publishing that needs a tag; drafts and existing tags go on; archived repositories refuse writes', async () => {
    const freeze = join(t.gitRoot, 'write-freeze');
    writeFileSync(freeze, '');
    try {
      expect((await create({ tagName: 'v8.0.0', target: 'main', title: 'x' }, 503)).message).toBe('write_freeze');
      await create({ tagName: 'v8.0.0', target: 'main', title: 'taslak', draft: true });
      expect((await m().post(`${api()}/releases/v8.0.0/publish`).expect(503)).body.message).toBe('write_freeze');
      tagCommit(gitDir, 'v8.1.0', main, true);
      await create({ tagName: 'v8.1.0', title: 'mevcut tag' });
    } finally {
      rmSync(freeze);
    }
    expect(tagObject('v8.0.0')).toBeNull();
    await people.owner.s.post(`${api()}/archive`).expect(200);
    try {
      await m().post(`${api()}/releases`, { tagName: 'v8.2.0', target: 'main', title: 'x' }).expect(403);
      await m().patch(`${api()}/releases/v8.1.0`, { title: 'x' }).expect(403);
      await m().delete(`${api()}/releases/v8.1.0`).expect(403);
      await people.reporter.s.get(`${api()}/releases/v8.1.0`).expect(200);
    } finally {
      await people.owner.s.post(`${api()}/unarchive`).expect(200);
    }
  });
});
