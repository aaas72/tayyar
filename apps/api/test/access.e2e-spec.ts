import { CreatePatResponseSchema, MemberSchema, ProjectSchema, RepositorySchema } from '@tayyar/shared';
import request from 'supertest';
import type { User } from '../src/generated/prisma/client.js';
import { ORIGIN, activeSession, as, cookie, createTestApp, createUser, type TestApp } from './helpers/app.js';

/**
 * Phase 3 authorization (PHASE_3_IMPLEMENTATION_PLAN B3–B9, B11, B12).
 * Repositories are metadata fixtures: creating them is Phase 4.
 */
describe('projects, repositories and memberships (e2e)', () => {
  let t: TestApp;
  let seq = 0;

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.close();
  });

  const P = '/api/v1/projects';
  const R = '/api/v1/repos';
  const uniq = (prefix: string) => `${prefix}-${Date.now().toString(36)}${(seq++).toString(36)}`;
  const session = async (user: User) => as(t, await activeSession(t, user));

  async function newProject(owner: User, extra: object = {}) {
    const creator = await session(await createUser(t, { role: 'PROJECT_MANAGER' }));
    const slug = uniq('p');
    const res = await creator.post(P, { slug, name: `Proje ${slug}`, ownerUsername: owner.username, ...extra }).expect(201);
    return { slug, id: ProjectSchema.parse(res.body).id };
  }

  async function addMember(owner: User, slug: string, user: User, role: string) {
    await (await session(owner)).post(`${P}/${slug}/members`, { username: user.username, role }).expect(201);
  }

  async function personalNamespace(user: User) {
    return t.prisma.namespace.upsert({
      where: { path: user.username },
      update: {},
      create: { path: user.username, kind: 'USER', userId: user.id },
    });
  }

  async function fixtureRepo(namespaceId: string, creator: User, opts: { isArchived?: boolean } = {}) {
    const slug = uniq('r');
    const repo = await t.prisma.repository.create({
      data: { namespaceId, slug, activeSlug: slug, createdById: creator.id, isArchived: opts.isArchived ?? false },
    });
    return { slug, id: repo.id };
  }

  async function personalRepo(owner: User, opts: { isArchived?: boolean } = {}) {
    const ns = await personalNamespace(owner);
    const repo = await fixtureRepo(ns.id, owner, opts);
    return { ...repo, path: `${R}/${owner.username}/${repo.slug}` };
  }

  async function projectRepo(slug: string, creator: User) {
    const ns = await t.prisma.namespace.findUniqueOrThrow({ where: { path: slug } });
    const repo = await fixtureRepo(ns.id, creator);
    return { ...repo, path: `${R}/${slug}/${repo.slug}` };
  }

  const auditOf = (action: string, where: object = {}) =>
    t.prisma.auditLog.findMany({ where: { action, ...where }, orderBy: { seq: 'asc' } });

  describe('project creation (B7, B11)', () => {
    it('ADMIN and PROJECT_MANAGER create a project; the creator is its first OWNER', async () => {
      for (const role of ['ADMIN', 'PROJECT_MANAGER'] as const) {
        const creator = await createUser(t, { role });
        const s = await session(creator);
        const slug = uniq('p');
        const res = await s.post(P, { slug: slug.toUpperCase(), name: '  Ödeme Servisi ', description: 'x' }).expect(201);
        const project = ProjectSchema.parse(res.body);
        expect(project).toMatchObject({ slug, name: 'Ödeme Servisi', description: 'x' });
        expect(project.access.role).toBe('OWNER');
        expect(project.access.permissions).toContain('member.manage');

        const ns = await t.prisma.namespace.findUniqueOrThrow({ where: { path: slug } });
        expect(ns).toMatchObject({ kind: 'PROJECT', projectId: project.id, userId: null });
        const members = await t.prisma.projectMember.findMany({ where: { projectId: project.id } });
        expect(members).toMatchObject([{ userId: creator.id, role: 'OWNER', grantedById: creator.id }]);
        const [audit] = await auditOf('project.created', { targetId: project.id });
        expect(audit).toMatchObject({ actorId: creator.id, namespaceId: ns.id, adminOverride: false });
        expect(audit!.metadata).toEqual({ slug, name: 'Ödeme Servisi', owner: creator.username });
      }
    });

    it('USER and AUDITOR cannot create projects (403)', async () => {
      for (const role of ['USER', 'AUDITOR'] as const) {
        const s = await session(await createUser(t, { role }));
        const slug = uniq('p');
        await s.post(P, { slug, name: 'x' }).expect(403);
        await expect(t.prisma.namespace.count({ where: { path: slug } })).resolves.toBe(0);
      }
    });

    it('another active user may be named as the first OWNER', async () => {
      const owner = await createUser(t);
      const creator = await createUser(t, { role: 'PROJECT_MANAGER' });
      const s = await session(creator);
      const slug = uniq('p');
      const res = await s.post(P, { slug, name: 'x', ownerUsername: owner.username }).expect(201);
      expect(res.body.access.role).toBeNull();
      const members = await t.prisma.projectMember.findMany({ where: { projectId: res.body.id } });
      expect(members).toMatchObject([{ userId: owner.id, role: 'OWNER', grantedById: creator.id }]);
      // The creator is not a member and, as a PROJECT_MANAGER, does not see it.
      await s.get(`${P}/${slug}`).expect(404);
      await (await session(owner)).get(`${P}/${slug}`).expect(200);
    });

    it('refuses unknown or inactive owners and leaves nothing behind', async () => {
      const s = await session(await createUser(t, { role: 'ADMIN' }));
      const suspended = await createUser(t, { status: 'SUSPENDED' });
      const slug = uniq('p');
      expect((await s.post(P, { slug, name: 'x', ownerUsername: 'nobody-here-x' }).expect(404)).body.message).toBe('user_not_found');
      expect((await s.post(P, { slug, name: 'x', ownerUsername: suspended.username }).expect(409)).body.message).toBe(
        'user_not_active',
      );
      await expect(t.prisma.namespace.count({ where: { path: slug } })).resolves.toBe(0);
    });

    it('slugs share the URL space with usernames and reserved names', async () => {
      const s = await session(await createUser(t, { role: 'ADMIN' }));
      const taken = await createUser(t);
      await personalNamespace(taken);
      expect((await s.post(P, { slug: taken.username, name: 'x' }).expect(409)).body.message).toBe('slug_taken');
      const { slug } = await newProject(await createUser(t));
      expect((await s.post(P, { slug, name: 'x' }).expect(409)).body.message).toBe('slug_taken');
      for (const bad of ['admin', 'api', 'a', 'Ab_c', 'a--b', '-ab', 'x'.repeat(33)]) {
        await s.post(P, { slug: bad, name: 'x' }).expect(400);
      }
      await s.post(P, { slug: uniq('p'), name: '' }).expect(400);
      await s.post(P, { slug: uniq('p'), name: 'x', extra: 1 }).expect(400);
    });
  });

  describe('visibility (B3, B5)', () => {
    it('a stranger gets 404 on every project route and does not see it in the list', async () => {
      const owner = await createUser(t);
      const { slug } = await newProject(owner);
      const stranger = await createUser(t);
      const s = await session(stranger);
      await s.get(`${P}/${slug}`).expect(404);
      await s.get(`${P}/${slug}/members`).expect(404);
      await s.post(`${P}/${slug}/members`, { username: stranger.username, role: 'REPORTER' }).expect(404);
      await s.post(`${P}/${slug}/members/${owner.id}/role`, { role: 'REPORTER' }).expect(404);
      await s.delete(`${P}/${slug}/members/${owner.id}`).expect(404);
      const list = await s.get(`${P}?q=${slug}`).expect(200);
      expect(list.body.items).toEqual([]);
      // Same answer as a project that does not exist.
      expect((await s.get(`${P}/${slug}`)).body).toEqual((await s.get(`${P}/no-such-project-x`)).body);
    });

    it('a stranger gets 404 for a personal repository and its collaborators', async () => {
      const owner = await createUser(t);
      const repo = await personalRepo(owner);
      const stranger = await createUser(t);
      const s = await session(stranger);
      await s.get(repo.path).expect(404);
      await s.get(`${repo.path}/collaborators`).expect(404);
      await s.post(`${repo.path}/collaborators`, { username: stranger.username, role: 'REPORTER' }).expect(404);
      expect((await s.get(`${R}?q=${repo.slug}`).expect(200)).body.items).toEqual([]);
      const mine = await (await session(owner)).get(`${R}?q=${repo.slug}`).expect(200);
      expect(mine.body.items.map((r: { fullName: string }) => r.fullName)).toEqual([`${owner.username}/${repo.slug}`]);
    });

    it('malformed paths are simply not found', async () => {
      const s = await session(await createUser(t));
      for (const path of [`${P}/Bad_Slug`, `${P}/a`, `${R}/Bad_Ns/repo`, `${R}/someone/x.git`, `${R}/someone/a..b`]) {
        await s.get(path).expect(404);
      }
    });

    it('an added member gets access at once and loses it at once when removed', async () => {
      const owner = await createUser(t);
      const { slug } = await newProject(owner);
      const repo = await projectRepo(slug, owner);
      const dev = await createUser(t);
      const s = await session(dev);
      await s.get(`${P}/${slug}`).expect(404);
      await s.get(repo.path).expect(404);

      await addMember(owner, slug, dev, 'DEVELOPER');
      const project = await s.get(`${P}/${slug}`).expect(200);
      expect(project.body.access.role).toBe('DEVELOPER');
      const r = RepositorySchema.parse((await s.get(repo.path).expect(200)).body);
      expect(r.access.permissions).toContain('repository.push');
      expect(r.access.permissions).not.toContain('member.manage');
      // ADR-055 §2: the list shows how many repositories and members a project has.
      expect((await s.get(`${P}?q=${slug}`)).body.items).toMatchObject([{ slug, role: 'DEVELOPER', repoCount: 1, memberCount: 2 }]);
      expect((await s.get(`${R}?q=${repo.slug}`)).body.items).toHaveLength(1);

      await (await session(owner)).delete(`${P}/${slug}/members/${dev.id}`).expect(204);
      await s.get(`${P}/${slug}`).expect(404);
      await s.get(repo.path).expect(404);
    });

    it('soft-deleted projects and repositories disappear', async () => {
      const owner = await createUser(t);
      const { slug, id } = await newProject(owner);
      const repo = await projectRepo(slug, owner);
      const personal = await personalRepo(owner);
      const s = await session(owner);
      await t.prisma.repository.update({ where: { id: personal.id }, data: { deletedAt: new Date(), activeSlug: null } });
      await s.get(personal.path).expect(404);
      await t.prisma.project.update({ where: { id }, data: { deletedAt: new Date() } });
      await s.get(`${P}/${slug}`).expect(404);
      await s.get(repo.path).expect(404);
      expect((await s.get(`${P}?q=${slug}`)).body.items).toEqual([]);
      expect((await s.get(`${R}?q=${repo.slug}`)).body.items).toEqual([]);
    });
  });

  describe('membership rules (B4, B8, B11)', () => {
    it('MAINTAINER manages only DEVELOPER and REPORTER', async () => {
      const owner = await createUser(t);
      const { slug } = await newProject(owner);
      const maintainer = await createUser(t);
      const other = await createUser(t);
      await addMember(owner, slug, maintainer, 'MAINTAINER');
      const m = await session(maintainer);

      const added = MemberSchema.parse((await m.post(`${P}/${slug}/members`, { username: other.username, role: 'DEVELOPER' }).expect(201)).body);
      expect(added).toMatchObject({ userId: other.id, role: 'DEVELOPER', status: 'ACTIVE' });
      await m.post(`${P}/${slug}/members/${other.id}/role`, { role: 'REPORTER' }).expect(200);
      for (const role of ['MAINTAINER', 'OWNER']) {
        const res = await m.post(`${P}/${slug}/members/${other.id}/role`, { role }).expect(403);
        expect(res.body.message).toBe('role_not_allowed');
      }
      const peer = await createUser(t);
      await m.post(`${P}/${slug}/members`, { username: peer.username, role: 'MAINTAINER' }).expect(403);
      await m.post(`${P}/${slug}/members/${owner.id}/role`, { role: 'REPORTER' }).expect(403);
      await m.delete(`${P}/${slug}/members/${owner.id}`).expect(403);
      await m.post(`${P}/${slug}/members/${maintainer.id}/role`, { role: 'OWNER' }).expect(403);
      await m.delete(`${P}/${slug}/members/${other.id}`).expect(204);
    });

    it('DEVELOPER and REPORTER manage nobody (403) but may leave', async () => {
      const owner = await createUser(t);
      const { slug } = await newProject(owner);
      const dev = await createUser(t);
      const rep = await createUser(t);
      await addMember(owner, slug, dev, 'DEVELOPER');
      await addMember(owner, slug, rep, 'REPORTER');
      const d = await session(dev);
      expect((await d.post(`${P}/${slug}/members`, { username: (await createUser(t)).username, role: 'REPORTER' }).expect(403)).body.message).toBe(
        'insufficient_permission',
      );
      await d.delete(`${P}/${slug}/members/${rep.id}`).expect(403);
      const members = await d.get(`${P}/${slug}/members`).expect(200);
      expect(members.body.map((x: { username: string }) => x.username).sort()).toEqual([dev.username, owner.username, rep.username].sort());
      expect(members.body[0]).not.toHaveProperty('email');
      // A DELETE without any body (no Content-Type) works too.
      const r = await activeSession(t, rep);
      await request(t.http)
        .delete(`${P}/${slug}/members/${rep.id}`)
        .set('Cookie', cookie(r.token))
        .set('Origin', ORIGIN)
        .set('X-CSRF-Token', r.csrf)
        .expect(204);
      const [audit] = await auditOf('member.removed', { targetId: rep.id });
      expect(audit!.metadata).toMatchObject({ resource: slug, previousRole: 'REPORTER', self: true });
    });

    it('OWNER grants OWNER; the last active OWNER cannot be removed or demoted', async () => {
      const owner = await createUser(t);
      const { slug } = await newProject(owner);
      const o = await session(owner);
      expect((await o.delete(`${P}/${slug}/members/${owner.id}`).expect(409)).body.message).toBe('last_owner');
      expect((await o.post(`${P}/${slug}/members/${owner.id}/role`, { role: 'MAINTAINER' }).expect(409)).body.message).toBe('last_owner');

      // A suspended second OWNER does not count.
      const second = await createUser(t);
      await addMember(owner, slug, second, 'OWNER');
      await t.prisma.user.update({ where: { id: second.id }, data: { status: 'SUSPENDED' } });
      await o.delete(`${P}/${slug}/members/${owner.id}`).expect(409);
      await t.prisma.user.update({ where: { id: second.id }, data: { status: 'ACTIVE' } });

      await o.post(`${P}/${slug}/members/${owner.id}/role`, { role: 'MAINTAINER' }).expect(200);
      const changed = await auditOf('member.role_changed', { targetId: owner.id });
      expect(changed.at(-1)!.metadata).toMatchObject({ role: 'MAINTAINER', previousRole: 'OWNER' });
      const s2 = await session(second);
      await s2.delete(`${P}/${slug}/members/${second.id}`).expect(409);
    });

    it('two OWNERs removing each other at the same time leave exactly one', async () => {
      for (let round = 0; round < 5; round++) {
        const a = await createUser(t);
        const b = await createUser(t);
        const { slug, id } = await newProject(a);
        await addMember(a, slug, b, 'OWNER');
        const [sa, sb] = [await session(a), await session(b)];
        const results = await Promise.all([
          sa.delete(`${P}/${slug}/members/${b.id}`),
          sb.delete(`${P}/${slug}/members/${a.id}`),
        ]);
        expect(results.map((r) => r.status).sort((x, y) => x - y)).toEqual([204, 409]);
        await expect(t.prisma.projectMember.count({ where: { projectId: id, role: 'OWNER' } })).resolves.toBe(1);
      }
    });

    it('only active users are added; duplicates, unknown users and bad roles are refused', async () => {
      const owner = await createUser(t);
      const { slug } = await newProject(owner);
      const o = await session(owner);
      const suspended = await createUser(t, { status: 'SUSPENDED' });
      expect((await o.post(`${P}/${slug}/members`, { username: suspended.username, role: 'REPORTER' }).expect(409)).body.message).toBe(
        'user_not_active',
      );
      expect((await o.post(`${P}/${slug}/members`, { username: 'nobody-here-x', role: 'REPORTER' }).expect(404)).body.message).toBe(
        'user_not_found',
      );
      expect((await o.post(`${P}/${slug}/members`, { username: owner.username, role: 'REPORTER' }).expect(409)).body.message).toBe(
        'already_member',
      );
      await o.post(`${P}/${slug}/members`, { username: suspended.username, role: 'ADMIN' }).expect(400);
      await o.post(`${P}/${slug}/members/not-a-uuid/role`, { role: 'REPORTER' }).expect(400);
    });

    it('IDOR: a MAINTAINER of one project cannot reach another; ids from other projects are not members', async () => {
      const owner1 = await createUser(t);
      const owner2 = await createUser(t);
      const p1 = await newProject(owner1);
      const p2 = await newProject(owner2);
      const maintainer = await createUser(t);
      const dev2 = await createUser(t);
      await addMember(owner1, p1.slug, maintainer, 'MAINTAINER');
      await addMember(owner2, p2.slug, dev2, 'DEVELOPER');
      const m = await session(maintainer);
      await m.post(`${P}/${p2.slug}/members`, { username: maintainer.username, role: 'DEVELOPER' }).expect(404);
      await m.delete(`${P}/${p2.slug}/members/${dev2.id}`).expect(404);
      // dev2's id under the project the MAINTAINER does manage.
      expect((await m.post(`${P}/${p1.slug}/members/${dev2.id}/role`, { role: 'REPORTER' }).expect(404)).body.message).toBe('not_a_member');
      await m.delete(`${P}/${p1.slug}/members/${dev2.id}`).expect(404);
      await expect(t.prisma.projectMember.findUnique({ where: { projectId_userId: { projectId: p2.id, userId: dev2.id } } })).resolves.toMatchObject({
        role: 'DEVELOPER',
      });
    });
  });

  describe('system roles (B6)', () => {
    it('ADMIN and AUDITOR read every project and repository; access is audited once per day', async () => {
      const owner = await createUser(t);
      const { slug } = await newProject(owner);
      const repo = await personalRepo(owner);
      for (const role of ['ADMIN', 'AUDITOR'] as const) {
        const reader = await createUser(t, { role });
        const s = await session(reader);
        const p = await s.get(`${P}/${slug}`).expect(200);
        expect(p.body.access).toMatchObject({ role: null, viaSystemRole: true });
        await s.get(`${P}/${slug}/members`).expect(200);
        expect((await s.get(`${P}?q=${slug}`)).body.items).toHaveLength(1);
        expect((await s.get(`${R}?q=${repo.slug}`)).body.items).toHaveLength(1);

        const r = RepositorySchema.parse((await s.get(repo.path).expect(200)).body);
        expect(r.access.permissions).toEqual(['project.read', 'repository.read']);
        await s.get(repo.path).expect(200);
        await s.get(`${repo.path}/collaborators`).expect(200);
        const marks = await auditOf('admin.repository.accessed', { actorId: reader.id, repositoryId: repo.id });
        expect(marks).toHaveLength(1);
        expect(marks[0]!.metadata).toEqual({ repository: `${owner.username}/${repo.slug}`, systemRole: role });

        // A new day is a new record (yesterday's mark does not count; moving the
        // clock a day would expire the session itself); another credential too.
        await t.prisma.adminAccessMark.updateMany({
          where: {
            repositoryId: repo.id,
            credentialId: { in: (await t.prisma.session.findMany({ where: { userId: reader.id } })).map((x) => x.id) },
          },
          data: { day: new Date(Date.now() - 86_400_000) },
        });
        await s.get(repo.path).expect(200);
        await (await session(reader)).get(repo.path).expect(200);
        await expect(auditOf('admin.repository.accessed', { actorId: reader.id, repositoryId: repo.id })).resolves.toHaveLength(3);
      }
      // The owner's own access is not an admin access.
      await (await session(owner)).get(repo.path).expect(200);
      await expect(auditOf('admin.repository.accessed', { actorId: owner.id })).resolves.toHaveLength(0);
    });

    it('AUDITOR never manages (403); ADMIN needs a reason (400) and is audited as an override', async () => {
      const owner = await createUser(t);
      const { slug } = await newProject(owner);
      const target = await createUser(t);
      const auditor = await session(await createUser(t, { role: 'AUDITOR' }));
      await auditor.post(`${P}/${slug}/members`, { username: target.username, role: 'REPORTER', reason: 'denetim' }).expect(403);

      const admin = await createUser(t, { role: 'ADMIN' });
      const a = await session(admin);
      expect((await a.post(`${P}/${slug}/members`, { username: target.username, role: 'REPORTER' }).expect(400)).body.message).toBe(
        'reason_required',
      );
      await a.post(`${P}/${slug}/members`, { username: target.username, role: 'REPORTER', reason: 'x' }).expect(400);
      await a.post(`${P}/${slug}/members`, { username: target.username, role: 'OWNER', reason: 'Proje sahibi ayrıldı, TKT-12' }).expect(201);
      const [audit] = await auditOf('member.added', { actorId: admin.id, targetId: target.id });
      expect(audit).toMatchObject({ adminOverride: true });
      expect(audit!.metadata).toMatchObject({ reason: 'Proje sahibi ayrıldı, TKT-12', role: 'OWNER', resource: slug });

      // No self-escalation through an override.
      expect((await a.post(`${P}/${slug}/members`, { username: admin.username, role: 'OWNER', reason: 'kendim' }).expect(403)).body.message).toBe(
        'self_change_not_allowed',
      );
      // A reason where none is needed is refused, so the record cannot look like an override.
      expect((await (await session(owner)).post(`${P}/${slug}/members`, { username: (await createUser(t)).username, role: 'REPORTER', reason: 'gerek yok' }).expect(400)).body.message).toBe(
        'reason_not_applicable',
      );
    });

    it('an ADMIN has no push or settings permission on a repository they do not belong to', async () => {
      const repo = await personalRepo(await createUser(t));
      const r = await (await session(await createUser(t, { role: 'ADMIN' }))).get(repo.path).expect(200);
      expect(r.body.access.permissions).not.toContain('repository.push');
      expect(r.body.access.permissions).not.toContain('repository.settings');
      expect(r.body.access.overridePermissions).toEqual(['member.manage', 'project.delete', 'repository.archive', 'repository.delete', 'repository.transfer']);
    });
  });

  describe('collaborators (B9)', () => {
    it('the owner of a personal repository manages its collaborators', async () => {
      const owner = await createUser(t);
      const repo = await personalRepo(owner);
      const dev = await createUser(t);
      const o = await session(owner);
      const added = await o.post(`${repo.path}/collaborators`, { username: dev.username, role: 'DEVELOPER' }).expect(201);
      expect(added.body).toMatchObject({ userId: dev.id, role: 'DEVELOPER' });
      const d = await session(dev);
      const r = await d.get(repo.path).expect(200);
      expect(r.body.access.role).toBe('DEVELOPER');
      await d.post(`${repo.path}/collaborators`, { username: (await createUser(t)).username, role: 'REPORTER' }).expect(403);
      await o.post(`${repo.path}/collaborators/${dev.id}/role`, { role: 'MAINTAINER' }).expect(200);
      await expect(auditOf('collaborator.role_changed', { targetId: dev.id, repositoryId: repo.id })).resolves.toHaveLength(1);
      await d.delete(`${repo.path}/collaborators/${dev.id}`).expect(204);
      await d.get(repo.path).expect(404);
      await expect(auditOf('collaborator.added', { targetId: dev.id, repositoryId: repo.id })).resolves.toHaveLength(1);
      await expect(auditOf('collaborator.removed', { targetId: dev.id, repositoryId: repo.id })).resolves.toHaveLength(1);
    });

    it('the owner cannot be a collaborator; OWNER is not a collaborator role', async () => {
      const owner = await createUser(t);
      const repo = await personalRepo(owner);
      const o = await session(owner);
      const admin = await session(await createUser(t, { role: 'ADMIN' }));
      expect((await admin.post(`${repo.path}/collaborators`, { username: owner.username, role: 'MAINTAINER', reason: 'deneme amaçlı' }).expect(409)).body.message).toBe(
        'owner_cannot_be_collaborator',
      );
      await o.post(`${repo.path}/collaborators`, { username: (await createUser(t)).username, role: 'OWNER' }).expect(400);
    });

    it('a collaborator role never lowers a project role', async () => {
      const owner = await createUser(t);
      const { slug } = await newProject(owner);
      const repo = await projectRepo(slug, owner);
      const m = await createUser(t);
      await addMember(owner, slug, m, 'MAINTAINER');
      await (await session(owner)).post(`${repo.path}/collaborators`, { username: m.username, role: 'REPORTER' }).expect(201);
      const r = await (await session(m)).get(repo.path).expect(200);
      expect(r.body.access.role).toBe('MAINTAINER');
    });

    it('an archived repository is readable but refuses write permissions', async () => {
      const owner = await createUser(t);
      const repo = await personalRepo(owner, { isArchived: true });
      const r = RepositorySchema.parse((await (await session(owner)).get(repo.path).expect(200)).body);
      expect(r.isArchived).toBe(true);
      expect(r.access.permissions).toContain('repository.read');
      expect(r.access.permissions).toContain('member.manage');
      expect(r.access.permissions).not.toContain('repository.push');
      expect(r.access.permissions).not.toContain('pull_request.merge');
    });
  });

  describe('personal access tokens (B12)', () => {
    it('read routes accept api:read; membership changes refuse any PAT', async () => {
      const owner = await createUser(t);
      const { slug } = await newProject(owner);
      const repo = await personalRepo(owner);
      const o = await session(owner);
      const token = CreatePatResponseSchema.parse(
        (await o.post('/api/v1/auth/tokens', { name: 'ci', scopes: ['api:write'], expiresInDays: 1 }).expect(201)).body,
      ).token;
      const bearer = { Authorization: `Bearer ${token}` };
      for (const path of [P, `${P}/${slug}`, `${P}/${slug}/members`, R, repo.path, `${repo.path}/collaborators`, '/api/v1/users?q=t-']) {
        await request(t.http).get(path).set(bearer).expect(200);
      }
      const other = await createUser(t);
      const writes = [
        request(t.http).post(`${P}/${slug}/members`).send({ username: other.username, role: 'REPORTER' }),
        request(t.http).post(`${P}/${slug}/members/${owner.id}/role`).send({ role: 'OWNER' }),
        request(t.http).delete(`${P}/${slug}/members/${owner.id}`),
        request(t.http).post(`${repo.path}/collaborators`).send({ username: other.username, role: 'REPORTER' }),
        request(t.http).post(P).send({ slug: uniq('p'), name: 'x' }),
      ];
      for (const write of writes) {
        const res = await write.set(bearer);
        expect(res.status).toBe(401);
        expect(res.body.message).toBe('pat_not_allowed');
      }
      await expect(t.prisma.projectMember.count({ where: { userId: other.id } })).resolves.toBe(0);
    });
  });

  describe('user directory (P3-10)', () => {
    it('finds active users by username or display name prefix, without email', async () => {
      const active = await createUser(t);
      const suspended = await createUser(t, { status: 'SUSPENDED' });
      const s = await session(await createUser(t));
      const res = await s.get(`/api/v1/users?q=${active.username}`).expect(200);
      expect(res.body).toEqual([{ id: active.id, username: active.username, displayName: active.displayName }]);
      expect((await s.get(`/api/v1/users?q=${encodeURIComponent(active.displayName.toLowerCase())}`)).body).toHaveLength(1);
      expect((await s.get(`/api/v1/users?q=${suspended.username}`)).body).toEqual([]);
      await s.get('/api/v1/users').expect(400);
      await s.get('/api/v1/users?q=').expect(400);
      await request(t.http).get('/api/v1/users?q=t-').expect(401);
    });
  });
});
