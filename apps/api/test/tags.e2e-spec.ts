import { RepositorySchema, TagListSchema, TagSchema } from '@tayyar/shared';
import { rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { User } from '../src/generated/prisma/client.js';
import { RepoStorage } from '../src/modules/git/repo-storage.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';
import { git, gitOk, workdir } from './helpers/git-client.js';
import { gitSync } from './helpers/git-fixture.js';

/**
 * Tags (PHASE_8 plan P8-03, ADR-044 §1-3, criteria H1-H3): the tag API with
 * its permissions and audit; tag writes need tag.create whatever the branch
 * rules say; the tag of a published release cannot be moved or deleted,
 * over HTTPS or the API, not even by the owner.
 */
describe('tags (e2e)', () => {
  let t: TestApp;
  let port: number;
  let owner: User;
  let ns: string;
  let gitDir: string;
  let repositoryId: string;
  let main: string;
  const people: Record<'owner' | 'maintainer' | 'developer' | 'reporter', { user: User; s: ReturnType<typeof as>; token: string }> = {} as never;
  let work: Awaited<ReturnType<typeof workdir>>;

  const api = () => `/api/v1/repos/${ns}/tagged`;
  const remote = (who: keyof typeof people) => `http://${people[who].user.username}:${people[who].token}@127.0.0.1:${port}/git/${ns}/tagged.git`;
  const push = (who: keyof typeof people, ...refspecs: string[]) => git(['push', '--porcelain', remote(who), ...refspecs], { cwd: work.dir });
  const pushOk = async (who: keyof typeof people, ...refspecs: string[]) => {
    const res = await push(who, ...refspecs);
    if (res.code !== 0) throw new Error(`push failed: ${res.stderr}`);
    return res;
  };
  const local = (args: string[]) => gitOk(args, { cwd: work.dir });
  const tagOid = (name: string): string | null => {
    try {
      return gitSync(gitDir, ['rev-parse', '--verify', '--quiet', `refs/tags/${name}`]);
    } catch {
      return null;
    }
  };
  const release = (tagName: string, draft: boolean) =>
    t.prisma.release.create({
      data: { repositoryId, tagName, targetSha: main, title: `Sürüm ${tagName}`, authorId: owner.id, isDraft: draft, publishedAt: draft ? null : new Date() },
    });

  beforeAll(async () => {
    t = await createTestApp({}, false, { internal: true });
    await t.app.listen(0, '127.0.0.1');
    port = ((t.http as Server).address() as AddressInfo).port;
    owner = await createUser(t);
    ns = owner.username;
    await t.prisma.namespace.create({ data: { path: ns, kind: 'USER', userId: owner.id } });
    const os = as(t, await activeSession(t, owner));
    const repo = RepositorySchema.parse((await os.post(`/api/v1/repos/${ns}`, { slug: 'tagged' }).expect(201)).body);
    repositoryId = repo.id;
    gitDir = t.app.get(RepoStorage).pathFor(repo.id);
    for (const [key, role] of [
      ['owner', null],
      ['maintainer', 'MAINTAINER'],
      ['developer', 'DEVELOPER'],
      ['reporter', 'REPORTER'],
    ] as const) {
      const user = key === 'owner' ? owner : await createUser(t);
      if (role) await os.post(`${api()}/collaborators`, { username: user.username, role }).expect(201);
      const s = key === 'owner' ? os : as(t, await activeSession(t, user));
      const token = (await s.post('/api/v1/auth/tokens', { name: 'git', scopes: ['repository:write'], expiresInDays: 1 }).expect(201)).body.token as string;
      people[key] = { user, s, token };
    }
    work = await workdir();
    main = await work.commit('README.md', '# tagged\n');
    await local(['tag', 'light']);
    await local(['tag', '-a', '-m', 'Annotated from a client', 'v0.1.0']);
    await pushOk('owner', 'main', 'refs/tags/light', 'refs/tags/v0.1.0');
  });

  afterAll(async () => {
    await t.close();
  });

  describe('API (H1, H3)', () => {
    it('lists pushed tags with their kind, tagger and commit; readers see no write flag', async () => {
      const list = TagListSchema.parse((await people.reporter.s.get(`${api()}/tags`).expect(200)).body);
      expect(list.canManage).toBe(false);
      expect(list.truncated).toBe(false);
      const byName = new Map(list.tags.map((x) => [x.name, x]));
      expect(byName.get('light')).toMatchObject({ annotated: false, tagger: null, commit: { oid: main }, release: null });
      expect(byName.get('v0.1.0')).toMatchObject({ annotated: true, subject: 'Annotated from a client', commit: { oid: main } });
      expect(TagListSchema.parse((await people.maintainer.s.get(`${api()}/tags`).expect(200)).body).canManage).toBe(true);
      expect(TagListSchema.parse((await people.developer.s.get(`${api()}/tags`).expect(200)).body).canManage).toBe(false);
      const stranger = as(t, await activeSession(t, await createUser(t)));
      await stranger.get(`${api()}/tags`).expect(404);
    });

    it('a MAINTAINER writes an annotated tag as themself; the audit has it; existing names are refused', async () => {
      const m = people.maintainer;
      const tag = TagSchema.parse((await m.s.post(`${api()}/tags`, { name: 'v0.2.0', target: 'main', message: '# Notlar\n\nİlk satır' }).expect(201)).body);
      expect(tag).toMatchObject({ name: 'v0.2.0', annotated: true, subject: '# Notlar', commit: { oid: main }, tagger: { name: m.user.displayName, email: m.user.email } });
      expect(gitSync(gitDir, ['cat-file', '-t', 'refs/tags/v0.2.0'])).toBe('tag');
      expect(gitSync(gitDir, ['cat-file', '-p', 'refs/tags/v0.2.0'])).toContain('# Notlar\n\nİlk satır');
      const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'tag.created', actorId: m.user.id } });
      expect(audit.metadata).toMatchObject({ tag: 'v0.2.0', commit: main, target: 'main' });
      expect((await m.s.post(`${api()}/tags`, { name: 'v0.2.0', target: 'main' }).expect(409)).body.message).toBe('tag_exists');
      expect((await m.s.post(`${api()}/tags`, { name: 'light', target: 'main' }).expect(409)).body.message).toBe('tag_exists');
      expect((await m.s.post(`${api()}/tags`, { name: 'v0.2.0/x', target: 'main' }).expect(409)).body.message).toBe('ref_conflict');
      expect((await m.s.post(`${api()}/tags`, { name: 'v9', target: 'nope' }).expect(404)).body.message).toBe('ref_not_found');
      for (const body of [{ name: '-x', target: 'main' }, { name: 'a..b', target: 'main' }, { name: 'x', target: 'main~1' }, { name: 'x', target: 'main', force: true }]) {
        await m.s.post(`${api()}/tags`, body).expect(400);
      }
      // a tag of an existing tag points at its commit
      const fromTag = TagSchema.parse((await m.s.post(`${api()}/tags`, { name: 'from-tag', target: 'v0.1.0' }).expect(201)).body);
      expect(fromTag).toMatchObject({ annotated: true, subject: 'from-tag', commit: { oid: main } });
    });

    it('only tag.create holders write tags; ADMIN gets no override; a stranger sees nothing', async () => {
      await people.developer.s.post(`${api()}/tags`, { name: 'dev', target: 'main' }).expect(403);
      await people.reporter.s.post(`${api()}/tags`, { name: 'rep', target: 'main' }).expect(403);
      await people.developer.s.delete(`${api()}/tags/light`).expect(403);
      const admin = as(t, await activeSession(t, await createUser(t, { role: 'ADMIN' })));
      await admin.get(`${api()}/tags`).expect(200);
      await admin.post(`${api()}/tags`, { name: 'adm', target: 'main' }).expect(403);
      await admin.post(`${api()}/tags`, { name: 'adm', target: 'main', reason: 'acil' }).expect(403);
      const stranger = as(t, await activeSession(t, await createUser(t)));
      await stranger.post(`${api()}/tags`, { name: 'str', target: 'main' }).expect(404);
      await stranger.delete(`${api()}/tags/light`).expect(404);
      expect(tagOid('dev')).toBeNull();
      expect(tagOid('adm')).toBeNull();
    });

    it('deletes a tag with "/" in its name; audits it; unknown tags are 404', async () => {
      await people.maintainer.s.post(`${api()}/tags`, { name: 'nightly/2026-12-06', target: 'main' }).expect(201);
      const object = tagOid('nightly/2026-12-06');
      await people.maintainer.s.delete(`${api()}/tags/nightly/2026-12-06`).expect(204);
      expect(tagOid('nightly/2026-12-06')).toBeNull();
      const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'tag.deleted' }, orderBy: { seq: 'desc' } });
      expect(audit.metadata).toMatchObject({ tag: 'nightly/2026-12-06', object, commit: main });
      expect((await people.maintainer.s.delete(`${api()}/tags/nightly/2026-12-06`).expect(404)).body.message).toBe('tag_not_found');
    });

    it('a write freeze refuses tag writes with 503; an archived repository with 403; reads go on', async () => {
      const freeze = join(t.gitRoot, 'write-freeze');
      writeFileSync(freeze, '');
      try {
        expect((await people.owner.s.post(`${api()}/tags`, { name: 'frozen', target: 'main' }).expect(503)).body.message).toBe('write_freeze');
        await people.owner.s.delete(`${api()}/tags/light`).expect(503);
        await people.owner.s.get(`${api()}/tags`).expect(200);
      } finally {
        rmSync(freeze);
      }
      await people.owner.s.post(`${api()}/archive`).expect(200);
      try {
        await people.owner.s.post(`${api()}/tags`, { name: 'arch', target: 'main' }).expect(403);
        await people.owner.s.delete(`${api()}/tags/light`).expect(403);
        await people.reporter.s.get(`${api()}/tags`).expect(200);
      } finally {
        await people.owner.s.post(`${api()}/unarchive`).expect(200);
      }
      expect(tagOid('frozen')).toBeNull();
      expect(tagOid('light')).not.toBeNull();
    });
  });

  describe('branch rules do not reach tags (H1)', () => {
    afterAll(async () => {
      await t.prisma.protectedBranch.deleteMany({ where: { repositoryId } });
    });

    it('a rule letting DEVELOPERs push does not let them tag; a rule matching the name does not stop a MAINTAINER', async () => {
      await people.maintainer.s.post(`${api()}/branch-protections`, { pattern: '**', requirePullRequest: false, requiredApprovals: 0, pushMinRole: 'DEVELOPER', allowDeletion: true }).expect(201);
      await people.maintainer.s.post(`${api()}/branch-protections`, { pattern: 'v*' }).expect(201);

      // DEVELOPER: branch push allowed by the rule, tag refused
      await local(['checkout', '-q', '-b', 'dev-branch']);
      await work.commit('dev.txt', 'dev\n');
      await pushOk('developer', 'dev-branch');
      await local(['tag', 'v0.3.0-dev']);
      const refused = await push('developer', 'refs/tags/v0.3.0-dev');
      expect(refused.code).not.toBe(0);
      expect(refused.stderr).toContain('refs/tags/v0.3.0-dev: creating, moving or deleting tags needs the Maintainer role.');
      expect(tagOid('v0.3.0-dev')).toBeNull();
      await people.developer.s.post(`${api()}/tags`, { name: 'v0.3.0-dev', target: 'dev-branch' }).expect(403);

      // MAINTAINER: the v* branch rule (PR required, no force) has no say over tags
      await pushOk('maintainer', 'refs/tags/v0.3.0-dev');
      expect(tagOid('v0.3.0-dev')).not.toBeNull();
      await people.maintainer.s.post(`${api()}/tags`, { name: 'v0.3.1', target: 'dev-branch' }).expect(201);
      await local(['tag', '-f', 'v0.3.0-dev', 'main']);
      await pushOk('maintainer', '--force', 'refs/tags/v0.3.0-dev');
      expect(gitSync(gitDir, ['rev-parse', 'refs/tags/v0.3.0-dev^{commit}'])).toBe(main);
      await pushOk('maintainer', ':refs/tags/v0.3.0-dev');
      await people.maintainer.s.delete(`${api()}/tags/v0.3.1`).expect(204);
      await local(['checkout', '-q', 'main']);
    });
  });

  describe('tags of published releases (H2)', () => {
    afterEach(async () => {
      await t.prisma.release.deleteMany({ where: { repositoryId } });
    });

    it('nobody moves or deletes them over HTTPS; the refusal is audited; drafts do not protect', async () => {
      await local(['tag', '-a', '-m', 'v1', 'v1.0.0', 'main']);
      await local(['tag', '-a', '-m', 'v1.1', 'v1.1.0', 'main']);
      await pushOk('maintainer', 'refs/tags/v1.0.0', 'refs/tags/v1.1.0');
      const object = tagOid('v1.0.0');
      await release('v1.0.0', false);
      await release('v1.1.0', true);

      for (const who of ['maintainer', 'owner'] as const) {
        const del = await push(who, ':refs/tags/v1.0.0');
        expect(del.code).not.toBe(0);
        expect(del.stderr).toContain('refs/tags/v1.0.0: the tag of a published release cannot be deleted; delete the release first.');
      }
      await work.commit('more.txt', 'more\n');
      await local(['tag', '-f', '-a', '-m', 'moved', 'v1.0.0']);
      const move = await push('owner', '--force', 'refs/tags/v1.0.0');
      expect(move.code).not.toBe(0);
      expect(move.stderr).toContain('refs/tags/v1.0.0: the tag of a published release cannot be moved; delete the release first.');
      expect(tagOid('v1.0.0')).toBe(object);
      const rejected = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'git.push.rejected', actorId: owner.id }, orderBy: { seq: 'desc' } });
      expect(rejected.metadata).toMatchObject({ reason: 'release_tag', refs: ['refs/tags/v1.0.0'] });

      // the draft's tag is not protected
      await pushOk('maintainer', ':refs/tags/v1.1.0');
      expect(tagOid('v1.1.0')).toBeNull();
      await local(['reset', '-q', '--hard', main]);
      await local(['tag', '-f', '-a', '-m', 'v1', 'v1.0.0', 'main']);
    });

    it('the API refuses deleting them (409 tag_in_release) until the release is gone', async () => {
      await people.maintainer.s.post(`${api()}/tags`, { name: 'v2.0.0', target: 'main' }).expect(201);
      const r = await release('v2.0.0', false);
      expect((await people.owner.s.delete(`${api()}/tags/v2.0.0`).expect(409)).body.message).toBe('tag_in_release');
      const listed = TagListSchema.parse((await people.reporter.s.get(`${api()}/tags`).expect(200)).body);
      expect(listed.tags.find((x) => x.name === 'v2.0.0')?.release).toEqual({ title: 'Sürüm v2.0.0', draft: false });
      await t.prisma.release.delete({ where: { id: r.id } });
      await people.owner.s.delete(`${api()}/tags/v2.0.0`).expect(204);
    });

    it('a draft release shows on its tag only to release.manage holders', async () => {
      await people.maintainer.s.post(`${api()}/tags`, { name: 'v3.0.0', target: 'main' }).expect(201);
      await release('v3.0.0', true);
      const forReporter = TagListSchema.parse((await people.reporter.s.get(`${api()}/tags`).expect(200)).body);
      expect(forReporter.tags.find((x) => x.name === 'v3.0.0')?.release).toBeNull();
      const forMaintainer = TagListSchema.parse((await people.maintainer.s.get(`${api()}/tags`).expect(200)).body);
      expect(forMaintainer.tags.find((x) => x.name === 'v3.0.0')?.release).toEqual({ title: 'Sürüm v3.0.0', draft: true });
    });
  });
});
