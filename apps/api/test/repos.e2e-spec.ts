import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { CreatableNamespaceSchema, DeletedRepositorySchema, ProjectSchema, RepositorySchema } from '@tayyar/shared';
import request from 'supertest';
import type { User } from '../src/generated/prisma/client.js';
import { RepoStorage } from '../src/modules/git/repo-storage.js';
import { RepositoryTrashJob } from '../src/modules/repositories/repository-trash.job.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';
import { gitSync } from './helpers/git-fixture.js';

const DAY = 86_400_000;

/**
 * Phase 4 repository lifecycle (PHASE_4_IMPLEMENTATION_PLAN D1–D3, D9–D11,
 * D13): creation on disk, settings, archive, transfer, delete, restore and
 * purge, with real git and a per-app storage root.
 */
describe('repository lifecycle (e2e)', () => {
  let t: TestApp;
  let storage: RepoStorage;
  let seq = 0;

  beforeAll(async () => {
    t = await createTestApp();
    storage = t.app.get(RepoStorage);
  });

  afterAll(async () => {
    await t.close();
  });

  const P = '/api/v1/projects';
  const R = '/api/v1/repos';
  const uniq = (prefix: string) => `${prefix}-${Date.now().toString(36)}${(seq++).toString(36)}`;
  const session = async (user: User) => as(t, await activeSession(t, user));
  const auditOf = (action: string, where: object = {}) =>
    t.prisma.auditLog.findMany({ where: { action, ...where }, orderBy: { seq: 'asc' } });

  /** A user with a personal namespace, as the admin API creates them. */
  async function person(opts: Parameters<typeof createUser>[1] = {}) {
    const user = await createUser(t, opts);
    await t.prisma.namespace.create({ data: { path: user.username, kind: 'USER', userId: user.id } });
    return user;
  }

  async function newProject(owner: User) {
    const creator = await session(await createUser(t, { role: 'PROJECT_MANAGER' }));
    const slug = uniq('p');
    const res = await creator.post(P, { slug, name: `Proje ${slug}`, ownerUsername: owner.username }).expect(201);
    return { slug, id: ProjectSchema.parse(res.body).id };
  }

  async function addMember(owner: User, slug: string, user: User, role: string) {
    await (await session(owner)).post(`${P}/${slug}/members`, { username: user.username, role }).expect(201);
  }

  async function createRepo(user: User, namespace: string, body: object = {}) {
    const slug = uniq('r');
    const res = await (await session(user)).post(`${R}/${namespace}`, { slug, ...body }).expect(201);
    return RepositorySchema.parse(res.body);
  }

  const repositoryDirs = () =>
    readdirSync(join(t.gitRoot, 'repositories'), { recursive: true }).filter((p) => String(p).endsWith('.git'));

  describe('creation (D1–D3)', () => {
    it('creates a bare repository at the UUID path with the platform configuration', async () => {
      const owner = await person();
      const s = await session(owner);
      const slug = uniq('r');
      const res = await s.post(`${R}/${owner.username}`, { slug: slug.toUpperCase(), description: ' Deneme ' }).expect(201);
      const repo = RepositorySchema.parse(res.body);
      expect(repo).toMatchObject({
        fullName: `${owner.username}/${slug}`,
        description: 'Deneme',
        defaultBranch: 'main',
        isEmpty: true,
        isArchived: false,
        namespaceKind: 'USER',
      });
      expect(repo.access.role).toBe('OWNER');

      const hex = repo.id.replaceAll('-', '');
      const path = join(t.gitRoot, 'repositories', hex.slice(-4, -2), hex.slice(-2), `${repo.id}.git`);
      expect(storage.pathFor(repo.id)).toBe(path);
      expect(existsSync(join(path, 'HEAD'))).toBe(true);
      // No user input in the path: only the id.
      expect(path).not.toContain(slug);
      expect(path).not.toContain(owner.username);
      const config = gitSync(null, ['config', '--file', join(path, 'config'), '--list']);
      expect(config).toContain(`core.hookspath=${join(t.gitRoot, 'hooks')}`);
      expect(config).toContain('receive.fsckobjects=true');
      expect(gitSync(path, ['symbolic-ref', 'HEAD'])).toBe('refs/heads/main');
      expect(gitSync(path, ['for-each-ref'])).toBe('');
      expect(readdirSync(join(t.gitRoot, 'tmp'))).toEqual([]);

      const [audit] = await auditOf('repository.created', { targetId: repo.id });
      expect(audit).toMatchObject({ actorId: owner.id, repositoryId: repo.id, adminOverride: false });
      expect(audit!.metadata).toEqual({ repository: repo.fullName, defaultBranch: 'main', initReadme: false });
      await s.get(`${R}/${repo.fullName}`).expect(200);
    });

    it('initialises with a README: user as author, platform as committer (D3)', async () => {
      const owner = await person();
      const repo = await createRepo(owner, owner.username, { initReadme: true, description: 'Açıklama', defaultBranch: 'trunk' });
      expect(repo).toMatchObject({ isEmpty: false, defaultBranch: 'trunk' });
      const path = storage.pathFor(repo.id);
      expect(gitSync(path, ['symbolic-ref', 'HEAD'])).toBe('refs/heads/trunk');
      const commit = gitSync(path, ['rev-parse', 'refs/heads/trunk']);
      expect(gitSync(path, ['log', '-1', '--format=%an|%ae|%cn|%ce|%s', commit])).toBe(
        `${owner.displayName}|${owner.email}|Tayyar|noreply@tayyar.invalid|Initial commit`,
      );
      expect(gitSync(path, ['ls-tree', '--name-only', commit])).toBe('README.md');
      expect(gitSync(path, ['cat-file', 'blob', `${commit}:README.md`])).toBe(`# ${repo.slug}\n\nAçıklama`);
    });

    it('in a project only MAINTAINER and OWNER create; others get 403 or 404', async () => {
      const owner = await createUser(t);
      const { slug } = await newProject(owner);
      const roles = { MAINTAINER: await createUser(t), DEVELOPER: await createUser(t), REPORTER: await createUser(t) };
      for (const [role, user] of Object.entries(roles)) await addMember(owner, slug, user, role);

      const created = await createRepo(owner, slug);
      expect(created).toMatchObject({ namespaceKind: 'PROJECT', namespace: slug });
      await createRepo(roles.MAINTAINER, slug);
      for (const user of [roles.DEVELOPER, roles.REPORTER]) {
        const res = await (await session(user)).post(`${R}/${slug}`, { slug: uniq('r') }).expect(403);
        expect(res.body.message).toBe('insufficient_permission');
      }
      const outsider = await session(await createUser(t));
      expect((await outsider.post(`${R}/${slug}`, { slug: uniq('r') }).expect(404)).body.message).toBe('not_found');
    });

    it('nobody creates in someone else’s personal namespace; ADMIN and AUDITOR have no override', async () => {
      const owner = await person();
      const other = await session(await person());
      await other.post(`${R}/${owner.username}`, { slug: uniq('r') }).expect(404);
      for (const role of ['ADMIN', 'AUDITOR'] as const) {
        const s = await session(await createUser(t, { role }));
        // No override exists for creation: a reason does not help either.
        await s.post(`${R}/${owner.username}`, { slug: uniq('r'), reason: 'gerekçe yazıyorum' }).expect(403);
        await s.post(`${R}/${owner.username}`, { slug: uniq('r') }).expect(403);
      }
      await other.post(`${R}/no-such-namespace`, { slug: uniq('r') }).expect(404);
      await other.post(`${R}/Bad_Path`, { slug: uniq('r') }).expect(404);
    });

    it('refuses a PAT, an invalid slug or branch, unknown fields', async () => {
      const owner = await person();
      const s = await session(owner);
      const token = (await s.post('/api/v1/auth/tokens', { name: 'ci', scopes: ['api:write'], expiresInDays: 1 }).expect(201)).body
        .token as string;
      const pat = await request(t.http)
        .post(`${R}/${owner.username}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ slug: uniq('r') })
        .expect(401);
      expect(pat.body.message).toBe('pat_not_allowed');
      for (const slug of ['a..b', 'x.git', '-x', '.x', 'x'.repeat(101), 'a/b', '', 'ş']) {
        await s.post(`${R}/${owner.username}`, { slug }).expect(400);
      }
      for (const defaultBranch of ['-x', 'a..b', 'HEAD', 'a b', '@{-1}', 'x.lock', '--output=/tmp/x']) {
        await s.post(`${R}/${owner.username}`, { slug: uniq('r'), defaultBranch }).expect(400);
      }
      await s.post(`${R}/${owner.username}`, { slug: uniq('r'), visibility: 'public' }).expect(400);
      expect(readdirSync(join(t.gitRoot, 'tmp'))).toEqual([]);
    });

    it('answers 409 for a taken slug and leaves no directory behind', async () => {
      const owner = await person();
      const repo = await createRepo(owner, owner.username);
      const before = repositoryDirs().length;
      const res = await (await session(owner)).post(`${R}/${owner.username}`, { slug: repo.slug }).expect(409);
      expect(res.body.message).toBe('slug_taken');
      expect(repositoryDirs()).toHaveLength(before);
      expect(readdirSync(join(t.gitRoot, 'tmp'))).toEqual([]);
    });

    it('two concurrent creations of the same slug: one wins, no orphan directory', async () => {
      const owner = await person();
      const s = await session(owner);
      const slug = uniq('r');
      const before = repositoryDirs().length;
      const results = await Promise.all([s.post(`${R}/${owner.username}`, { slug }), s.post(`${R}/${owner.username}`, { slug })]);
      expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([201, 409]);
      expect(repositoryDirs()).toHaveLength(before + 1);
    });

    it('lists the namespaces the caller may create in', async () => {
      const user = await person();
      const owner = await createUser(t);
      const maintained = await newProject(owner);
      const developed = await newProject(owner);
      await addMember(owner, maintained.slug, user, 'MAINTAINER');
      await addMember(owner, developed.slug, user, 'DEVELOPER');
      const res = await (await session(user)).get('/api/v1/namespaces/creatable').expect(200);
      const list = res.body.map((n: unknown) => CreatableNamespaceSchema.parse(n));
      expect(list).toEqual([
        { path: user.username, kind: 'USER', name: user.displayName },
        { path: maintained.slug, kind: 'PROJECT', name: `Proje ${maintained.slug}` },
      ]);
    });
  });

  describe('settings and archive (D9)', () => {
    it('MAINTAINER edits the description; REPORTER may not', async () => {
      const owner = await createUser(t);
      const { slug } = await newProject(owner);
      const maintainer = await createUser(t);
      const reporter = await createUser(t);
      await addMember(owner, slug, maintainer, 'MAINTAINER');
      await addMember(owner, slug, reporter, 'REPORTER');
      const repo = await createRepo(owner, slug);
      const res = await (await session(maintainer)).patch(`${R}/${repo.fullName}`, { description: '  yeni ' }).expect(200);
      expect(res.body.description).toBe('yeni');
      await (await session(reporter)).patch(`${R}/${repo.fullName}`, { description: 'x' }).expect(403);
      await (await session(maintainer)).patch(`${R}/${repo.fullName}`, { description: 'x'.repeat(1001) }).expect(400);
      const [audit] = await auditOf('repository.updated', { targetId: repo.id });
      expect(audit).toMatchObject({ actorId: maintainer.id });
    });

    it('OWNER archives and unarchives; archived repositories stay readable but refuse writes', async () => {
      const owner = await createUser(t);
      const { slug } = await newProject(owner);
      const maintainer = await createUser(t);
      await addMember(owner, slug, maintainer, 'MAINTAINER');
      const repo = await createRepo(owner, slug);
      const o = await session(owner);
      await (await session(maintainer)).post(`${R}/${repo.fullName}/archive`).expect(403);

      await o.put(`${R}/${repo.fullName}/ci/secrets/ESKI`, { value: 'deger' }).expect(201);
      const archived = RepositorySchema.parse((await o.post(`${R}/${repo.fullName}/archive`).expect(200)).body);
      expect(archived.isArchived).toBe(true);
      expect(archived.access.permissions).not.toContain('repository.push');
      expect((await o.post(`${R}/${repo.fullName}/archive`).expect(409)).body.message).toBe('already_archived');
      const read = await (await session(maintainer)).get(`${R}/${repo.fullName}`).expect(200);
      expect(read.body.isArchived).toBe(true);
      // read-only includes the settings that loosen protection or let others copy it
      expect((await o.patch(`${R}/${repo.fullName}`, { secretScanEnabled: false }).expect(403)).body.message).toBe('repository_archived');
      expect((await o.patch(`${R}/${repo.fullName}`, { templateScope: 'MEMBERS' }).expect(403)).body.message).toBe('repository_archived');
      expect((await o.delete(`${R}/${repo.fullName}/ci/secrets/ESKI`).expect(403)).body.message).toBe('repository_archived');

      await o.post(`${R}/${repo.fullName}/unarchive`).expect(200);
      expect((await o.post(`${R}/${repo.fullName}/unarchive`).expect(409)).body.message).toBe('not_archived');
      expect(await auditOf('repository.archived', { targetId: repo.id })).toHaveLength(1);
      expect(await auditOf('repository.unarchived', { targetId: repo.id })).toHaveLength(1);
    });

    it('ADMIN archives only with a reason (override); AUDITOR may not', async () => {
      const owner = await person();
      const repo = await createRepo(owner, owner.username);
      const admin = await session(await createUser(t, { role: 'ADMIN' }));
      expect((await admin.post(`${R}/${repo.fullName}/archive`).expect(400)).body.message).toBe('reason_required');
      await admin.post(`${R}/${repo.fullName}/archive`, { reason: 'Proje sona erdi' }).expect(200);
      const [audit] = await auditOf('repository.archived', { targetId: repo.id });
      expect(audit).toMatchObject({ adminOverride: true });
      expect(audit!.metadata).toMatchObject({ reason: 'Proje sona erdi' });
      const auditor = await session(await createUser(t, { role: 'AUDITOR' }));
      await auditor.post(`${R}/${repo.fullName}/unarchive`).expect(403);
      // The owner does not send a reason.
      expect((await (await session(owner)).post(`${R}/${repo.fullName}/unarchive`, { reason: 'gerek yok ama' }).expect(400)).body.message).toBe(
        'reason_not_applicable',
      );
    });
  });

  describe('transfer (D10)', () => {
    it('OWNER moves a personal repository into a project they maintain; the disk path stays', async () => {
      const owner = await person();
      const projectOwner = await createUser(t);
      const { slug } = await newProject(projectOwner);
      await addMember(projectOwner, slug, owner, 'MAINTAINER');
      const repo = await createRepo(owner, owner.username, { initReadme: true });
      const path = storage.pathFor(repo.id);
      const o = await session(owner);

      const moved = RepositorySchema.parse((await o.post(`${R}/${repo.fullName}/transfer`, { namespace: slug }).expect(200)).body);
      expect(moved).toMatchObject({ id: repo.id, fullName: `${slug}/${repo.slug}`, namespaceKind: 'PROJECT' });
      expect(moved.access.role).toBe('MAINTAINER');
      await o.get(`${R}/${repo.fullName}`).expect(404);
      await (await session(projectOwner)).get(`${R}/${moved.fullName}`).expect(200);
      expect(storage.pathFor(repo.id)).toBe(path);
      expect(existsSync(join(path, 'HEAD'))).toBe(true);
      const [audit] = await auditOf('repository.transferred', { targetId: repo.id });
      expect(audit!.metadata).toEqual({ repository: moved.fullName, from: repo.fullName, to: moved.fullName });
    });

    it('OWNER may not move into a namespace where they cannot create', async () => {
      const owner = await person();
      const projectOwner = await createUser(t);
      const developed = await newProject(projectOwner);
      const foreign = await newProject(projectOwner);
      await addMember(projectOwner, developed.slug, owner, 'DEVELOPER');
      const other = await person();
      const repo = await createRepo(owner, owner.username);
      const o = await session(owner);
      const transfer = (namespace: string) => o.post(`${R}/${repo.fullName}/transfer`, { namespace });
      expect((await transfer(developed.slug).expect(403)).body.message).toBe('target_not_allowed');
      expect((await transfer(foreign.slug).expect(404)).body.message).toBe('target_not_found');
      expect((await transfer(other.username).expect(404)).body.message).toBe('target_not_found');
      expect((await transfer('no-such-ns').expect(404)).body.message).toBe('target_not_found');
      expect((await transfer(owner.username).expect(400)).body.message).toBe('same_namespace');
      await o.post(`${R}/${repo.fullName}/transfer`, { namespace: 'Bad Path' }).expect(400);
      await o.get(`${R}/${repo.fullName}`).expect(200);
    });

    it('MAINTAINER of a project repository may not transfer it', async () => {
      const owner = await person();
      const { slug } = await newProject(owner);
      const maintainer = await person();
      await addMember(owner, slug, maintainer, 'MAINTAINER');
      const repo = await createRepo(owner, slug);
      await (await session(maintainer)).post(`${R}/${repo.fullName}/transfer`, { namespace: maintainer.username }).expect(403);
    });

    it('a taken slug in the target answers 409', async () => {
      const owner = await person();
      const { slug } = await newProject(owner);
      const repo = await createRepo(owner, owner.username);
      await (await session(owner)).post(`${R}/${slug}`, { slug: repo.slug }).expect(201);
      expect((await (await session(owner)).post(`${R}/${repo.fullName}/transfer`, { namespace: slug }).expect(409)).body.message).toBe(
        'slug_taken',
      );
    });

    it('ADMIN with a reason moves any repository to any active user; the new owner’s collaborator row goes', async () => {
      const leaver = await person();
      const heir = await person();
      const repo = await createRepo(leaver, leaver.username);
      await (await session(leaver)).post(`${R}/${repo.fullName}/collaborators`, { username: heir.username, role: 'DEVELOPER' }).expect(201);
      const admin = await session(await createUser(t, { role: 'ADMIN' }));
      expect((await admin.post(`${R}/${repo.fullName}/transfer`, { namespace: heir.username }).expect(400)).body.message).toBe(
        'reason_required',
      );
      const moved = await admin
        .post(`${R}/${repo.fullName}/transfer`, { namespace: heir.username, reason: 'Çalışan ayrıldı' })
        .expect(200);
      expect(moved.body.fullName).toBe(`${heir.username}/${repo.slug}`);
      await expect(t.prisma.repositoryMember.count({ where: { repositoryId: repo.id } })).resolves.toBe(0);
      const view = await (await session(heir)).get(`${R}/${heir.username}/${repo.slug}`).expect(200);
      expect(view.body.access.role).toBe('OWNER');
      await (await session(leaver)).get(`${R}/${heir.username}/${repo.slug}`).expect(404);
      const [audit] = await auditOf('repository.transferred', { targetId: repo.id });
      expect(audit).toMatchObject({ adminOverride: true });
      expect(audit!.metadata).toMatchObject({ reason: 'Çalışan ayrıldı' });

      // B4: never into the ADMIN's own namespace, which would make them OWNER
      const adminUser = await createUser(t, { role: 'ADMIN' });
      await t.prisma.namespace.create({ data: { path: adminUser.username, kind: 'USER', userId: adminUser.id } });
      const self = await session(adminUser);
      expect((await self.post(`${R}/${heir.username}/${repo.slug}/transfer`, { namespace: adminUser.username, reason: 'kendime alıyorum' }).expect(403)).body.message).toBe('override_self_target');
      await (await session(heir)).get(`${R}/${heir.username}/${repo.slug}`).expect(200);

      const suspended = await person({ status: 'SUSPENDED' });
      const res = await admin.post(`${R}/${heir.username}/${repo.slug}/transfer`, { namespace: suspended.username, reason: 'deneme amaçlı' });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('user_not_active');
    });
  });

  describe('delete, restore and purge (D11)', () => {
    it('OWNER deletes: hidden at once, directory in trash, slug free again', async () => {
      const owner = await person();
      const repo = await createRepo(owner, owner.username, { initReadme: true });
      const o = await session(owner);
      await o.delete(`${R}/${repo.fullName}`).expect(204);
      await o.get(`${R}/${repo.fullName}`).expect(404);
      const list = await o.get(R).expect(200);
      expect(list.body.items.map((r: { id: string }) => r.id)).not.toContain(repo.id);
      expect(existsSync(storage.pathFor(repo.id))).toBe(false);
      expect(existsSync(join(storage.trashPathFor(repo.id), 'HEAD'))).toBe(true);
      const again = await createRepo(owner, owner.username, {});
      const reused = await o.post(`${R}/${owner.username}`, { slug: repo.slug }).expect(201);
      expect(reused.body.id).not.toBe(repo.id);
      expect(again.id).not.toBe(repo.id);
      const [audit] = await auditOf('repository.deleted', { targetId: repo.id });
      expect(audit).toMatchObject({ actorId: owner.id, adminOverride: false });
    });

    it('MAINTAINER may not delete; ADMIN only with a reason', async () => {
      const owner = await createUser(t);
      const { slug } = await newProject(owner);
      const maintainer = await createUser(t);
      await addMember(owner, slug, maintainer, 'MAINTAINER');
      const repo = await createRepo(owner, slug);
      await (await session(maintainer)).delete(`${R}/${repo.fullName}`).expect(403);
      const admin = await session(await createUser(t, { role: 'ADMIN' }));
      await admin.delete(`${R}/${repo.fullName}`).expect(400);
      await admin.delete(`${R}/${repo.fullName}`, { reason: 'Hatalı oluşturuldu' }).expect(204);
      const [audit] = await auditOf('repository.deleted', { targetId: repo.id });
      expect(audit).toMatchObject({ adminOverride: true });
    });

    it('only ADMIN lists and restores, always with a reason; a reused slug blocks the restore', async () => {
      const owner = await person();
      const repo = await createRepo(owner, owner.username, { initReadme: true });
      const o = await session(owner);
      await o.delete(`${R}/${repo.fullName}`).expect(204);
      const adminUser = await createUser(t, { role: 'ADMIN' });
      const admin = await session(adminUser);

      for (const s of [o, await session(await createUser(t, { role: 'AUDITOR' }))]) {
        await s.get('/api/v1/admin/repos/deleted').expect(403);
        await s.post(`/api/v1/admin/repos/${repo.id}/restore`, { reason: 'geri istiyorum' }).expect(403);
      }
      const list = (await admin.get('/api/v1/admin/repos/deleted').expect(200)).body.map((r: unknown) => DeletedRepositorySchema.parse(r));
      const entry = list.find((r: { id: string }) => r.id === repo.id);
      expect(entry.fullName).toBe(repo.fullName);
      expect(new Date(entry.purgeAfter).getTime() - new Date(entry.deletedAt).getTime()).toBe(30 * DAY);

      await admin.post(`/api/v1/admin/repos/${repo.id}/restore`).expect(400);
      const blocker = await o.post(`${R}/${owner.username}`, { slug: repo.slug }).expect(201);
      expect((await admin.post(`/api/v1/admin/repos/${repo.id}/restore`, { reason: 'Yanlışlıkla silindi' }).expect(409)).body.message).toBe(
        'slug_taken',
      );
      expect(existsSync(storage.trashPathFor(repo.id))).toBe(true);
      await o.delete(`${R}/${owner.username}/${repo.slug}`).expect(204);
      await t.prisma.repository.findUniqueOrThrow({ where: { id: blocker.body.id } });

      const restored = await admin.post(`/api/v1/admin/repos/${repo.id}/restore`, { reason: 'Yanlışlıkla silindi' }).expect(200);
      expect(restored.body).toMatchObject({ id: repo.id, fullName: repo.fullName });
      expect(existsSync(join(storage.pathFor(repo.id), 'HEAD'))).toBe(true);
      expect(existsSync(storage.trashPathFor(repo.id))).toBe(false);
      await o.get(`${R}/${repo.fullName}`).expect(200);
      const [audit] = await auditOf('repository.restored', { targetId: repo.id });
      expect(audit).toMatchObject({ actorId: adminUser.id, adminOverride: true });
      expect(audit!.metadata).toEqual({ repository: repo.fullName, reason: 'Yanlışlıkla silindi' });
      await admin.post(`/api/v1/admin/repos/${repo.id}/restore`, { reason: 'Yanlışlıkla silindi' }).expect(404);
    });

    it('a repository of a deleted project cannot be restored', async () => {
      const owner = await createUser(t);
      const project = await newProject(owner);
      const repo = await createRepo(owner, project.slug);
      await (await session(owner)).delete(`${R}/${repo.fullName}`).expect(204);
      await t.prisma.project.update({ where: { id: project.id }, data: { deletedAt: new Date() } });
      const admin = await session(await createUser(t, { role: 'ADMIN' }));
      const res = await admin.post(`/api/v1/admin/repos/${repo.id}/restore`, { reason: 'geri getir' }).expect(409);
      expect(res.body.message).toBe('namespace_deleted');
    });

    it('the hourly job purges after 30 days: directory and row go, audit stays', async () => {
      const owner = await person();
      const old = await createRepo(owner, owner.username);
      const recent = await createRepo(owner, owner.username);
      const o = await session(owner);
      await o.delete(`${R}/${old.fullName}`).expect(204);
      await o.delete(`${R}/${recent.fullName}`).expect(204);
      // Pretend `old` was deleted 31 days ago.
      await t.prisma.repository.update({ where: { id: old.id }, data: { deletedAt: new Date(Date.now() - 31 * DAY) } });

      const result = await t.app.get(RepositoryTrashJob).run();
      expect(result.ran).toBe(true);
      expect(result.purged).toBeGreaterThanOrEqual(1);
      await expect(t.prisma.repository.findUnique({ where: { id: old.id } })).resolves.toBeNull();
      expect(existsSync(storage.trashPathFor(old.id))).toBe(false);
      await expect(t.prisma.repository.findUnique({ where: { id: recent.id } })).resolves.not.toBeNull();
      expect(existsSync(storage.trashPathFor(recent.id))).toBe(true);

      const [purged] = await auditOf('repository.purged', { targetId: old.id });
      expect(purged).toMatchObject({ actorType: 'SYSTEM', actorId: null, repositoryId: old.id });
      expect(purged!.metadata).toEqual({ repository: old.fullName, retentionDays: 30 });
      expect(await auditOf('repository.created', { targetId: old.id })).toHaveLength(1);
    });
  });

  describe('project settings and delete (D12)', () => {
    it('OWNER renames and describes; MAINTAINER and ADMIN may not', async () => {
      const owner = await createUser(t);
      const { slug, id } = await newProject(owner);
      const maintainer = await createUser(t);
      await addMember(owner, slug, maintainer, 'MAINTAINER');
      const o = await session(owner);
      const res = await o.patch(`${P}/${slug}`, { name: '  Yeni Ad ', description: 'açıklama' }).expect(200);
      expect(ProjectSchema.parse(res.body)).toMatchObject({ slug, name: 'Yeni Ad', description: 'açıklama' });
      await o.patch(`${P}/${slug}`, {}).expect(400);
      await o.patch(`${P}/${slug}`, { name: '' }).expect(400);
      await o.patch(`${P}/${slug}`, { slug: 'other' }).expect(400);
      await (await session(maintainer)).patch(`${P}/${slug}`, { name: 'x' }).expect(403);
      await (await session(await createUser(t, { role: 'ADMIN' }))).patch(`${P}/${slug}`, { name: 'x', reason: 'deneme amaçlı' }).expect(403);
      const [audit] = await auditOf('project.updated', { targetId: id });
      expect(audit!.metadata).toEqual({ project: slug, fields: ['description', 'name'] });
    });

    it('a project with active repositories cannot be deleted; trashed ones do not count', async () => {
      const owner = await createUser(t);
      const project = await newProject(owner);
      const repo = await createRepo(owner, project.slug);
      const o = await session(owner);
      expect((await o.delete(`${P}/${project.slug}`).expect(409)).body.message).toBe('project_not_empty');
      await o.delete(`${R}/${repo.fullName}`).expect(204);
      await o.delete(`${P}/${project.slug}`).expect(204);

      await o.get(`${P}/${project.slug}`).expect(404);
      await o.post(`${R}/${project.slug}`, { slug: uniq('r') }).expect(404);
      const list = await o.get(P).expect(200);
      expect(list.body.items.map((p: { id: string }) => p.id)).not.toContain(project.id);
      // The slug stays reserved (DATABASE_DESIGN §8).
      const admin = await session(await createUser(t, { role: 'ADMIN' }));
      expect((await admin.post(P, { slug: project.slug, name: 'x' }).expect(409)).body.message).toBe('slug_taken');
      const [audit] = await auditOf('project.deleted', { targetId: project.id });
      expect(audit).toMatchObject({ actorId: owner.id, adminOverride: false });
    });

    it('MAINTAINER may not delete; ADMIN only with a reason', async () => {
      const owner = await createUser(t);
      const project = await newProject(owner);
      const maintainer = await createUser(t);
      await addMember(owner, project.slug, maintainer, 'MAINTAINER');
      await (await session(maintainer)).delete(`${P}/${project.slug}`).expect(403);
      await (await session(await createUser(t, { role: 'AUDITOR' }))).delete(`${P}/${project.slug}`, { reason: 'deneme amaçlı' }).expect(403);
      const admin = await session(await createUser(t, { role: 'ADMIN' }));
      expect((await admin.delete(`${P}/${project.slug}`).expect(400)).body.message).toBe('reason_required');
      await admin.delete(`${P}/${project.slug}`, { reason: 'Proje kapatıldı' }).expect(204);
      const [audit] = await auditOf('project.deleted', { targetId: project.id });
      expect(audit).toMatchObject({ adminOverride: true });
      expect(audit!.metadata).toEqual({ project: project.slug, reason: 'Proje kapatıldı' });
    });

    it('nothing enters a deleted project: transfer answers 404', async () => {
      const owner = await person();
      const project = await newProject(owner);
      const o = await session(owner);
      await o.delete(`${P}/${project.slug}`).expect(204);
      const repo = await createRepo(owner, owner.username);
      expect((await o.post(`${R}/${repo.fullName}/transfer`, { namespace: project.slug }).expect(404)).body.message).toBe(
        'target_not_found',
      );
      const admin = await session(await createUser(t, { role: 'ADMIN' }));
      await admin.post(`${R}/${repo.fullName}/transfer`, { namespace: project.slug, reason: 'deneme amaçlı' }).expect(404);
    });

    it('a repository created while the project is deleted: either the repository or the delete wins, never both', async () => {
      for (let i = 0; i < 5; i++) {
        const owner = await createUser(t);
        const project = await newProject(owner);
        const o = await session(owner);
        const [created, deleted] = await Promise.all([o.post(`${R}/${project.slug}`, { slug: uniq('r') }), o.delete(`${P}/${project.slug}`)]);
        expect([`${created.status}/${deleted.status}`]).toContainEqual(expect.stringMatching(/^(201\/409|404\/204)$/));
        const active = await t.prisma.repository.count({ where: { namespace: { path: project.slug }, deletedAt: null } });
        const gone = (await t.prisma.project.findUniqueOrThrow({ where: { id: project.id } })).deletedAt !== null;
        expect(active > 0 && gone).toBe(false);
      }
    });
  });
});
