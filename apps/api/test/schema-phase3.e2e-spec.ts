import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import type { Db } from '../src/core/prisma/prisma.service.js';
import { appClient, attempt } from './helpers/db.js';

/**
 * Phase 3 migration (DATABASE_DESIGN §6b): namespace ownership, slug formats,
 * soft-delete-friendly repository uniqueness (active_slug) and membership
 * tables. Every statement runs as tayyar_app in an always-rolled-back
 * transaction.
 */
describe('Phase 3 schema (e2e)', () => {
  let app: PrismaClient;

  beforeAll(() => {
    app = appClient();
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  const name = () => `p3-${randomUUID().slice(0, 8)}`;

  async function userIn(tx: Db) {
    const username = name();
    return tx.user.create({ data: { username, email: `${username}@example.invalid`, displayName: 'Schema Probe' } });
  }

  async function projectIn(tx: Db, path = name()) {
    const creator = await userIn(tx);
    const project = await tx.project.create({ data: { name: 'Probe', createdById: creator.id } });
    const namespace = await tx.namespace.create({ data: { path, kind: 'PROJECT', projectId: project.id } });
    return { creator, project, namespace };
  }

  const repo = (namespaceId: string, createdById: string, slug: string, extra: Record<string, unknown> = {}) => ({
    namespaceId,
    createdById,
    slug,
    activeSlug: slug,
    ...extra,
  });

  describe('namespaces', () => {
    it('a PROJECT namespace needs a project and no user', async () => {
      const noProject = await attempt(app, (tx) => tx.namespace.create({ data: { path: name(), kind: 'PROJECT' } }));
      expect(noProject?.message).toMatch(/namespaces_owner_xor/);
      const both = await attempt(app, async (tx) => {
        const { project } = await projectIn(tx);
        const user = await userIn(tx);
        await tx.namespace.create({ data: { path: name(), kind: 'PROJECT', projectId: project.id, userId: user.id } });
      });
      expect(both?.message).toMatch(/namespaces_owner_xor/);
    });

    it('a project gets at most one namespace', async () => {
      const error = await attempt(app, async (tx) => {
        const { project } = await projectIn(tx);
        await tx.namespace.create({ data: { path: name(), kind: 'PROJECT', projectId: project.id } });
      });
      expect(error?.message).toMatch(/Unique constraint|project_id/);
    });

    it.each(['ab', 'Team', 'a_b', 'team--x', '-team'])('rejects the namespace path %j', async (path) => {
      const error = await attempt(app, (tx) => projectIn(tx, path));
      expect(error?.message).toMatch(/namespaces_path_format|namespaces_path_lowercase/);
    });

    it('accepts a valid project namespace', async () => {
      expect(await attempt(app, (tx) => projectIn(tx, 'odeme-sistemi'))).toBeUndefined();
    });
  });

  describe('projects', () => {
    it('limits name and description length', async () => {
      const empty = await attempt(app, async (tx) => tx.project.create({ data: { name: '', createdById: (await userIn(tx)).id } }));
      expect(empty?.message).toMatch(/projects_name_length/);
      const long = await attempt(app, async (tx) =>
        tx.project.create({ data: { name: 'ok', description: 'x'.repeat(1001), createdById: (await userIn(tx)).id } }),
      );
      expect(long?.message).toMatch(/projects_description_length/);
    });
  });

  describe('repositories', () => {
    it.each(['a', 'api', 'my.repo', 'web_app', 'x-1', 'a'.repeat(100)])('accepts the slug %j', async (slug) => {
      const error = await attempt(app, async (tx) => {
        const { creator, namespace } = await projectIn(tx);
        await tx.repository.create({ data: repo(namespace.id, creator.id, slug) });
      });
      expect(error).toBeUndefined();
    });

    it.each(['', '.hidden', 'end.', 'Api', 'x.git', 'a..b', 'with space', 'a/b', 'a'.repeat(101), '-x'])(
      'rejects the slug %j',
      async (slug) => {
        const error = await attempt(app, async (tx) => {
          const { creator, namespace } = await projectIn(tx);
          await tx.repository.create({ data: repo(namespace.id, creator.id, slug) });
        });
        expect(error?.message).toMatch(/repositories_slug_format|repositories_active_slug/);
      },
    );

    it('active_slug must equal slug while active and be NULL once deleted', async () => {
      const mismatch = await attempt(app, async (tx) => {
        const { creator, namespace } = await projectIn(tx);
        await tx.repository.create({ data: repo(namespace.id, creator.id, 'api', { activeSlug: 'other' }) });
      });
      expect(mismatch?.message).toMatch(/repositories_active_slug/);
      const missing = await attempt(app, async (tx) => {
        const { creator, namespace } = await projectIn(tx);
        await tx.repository.create({ data: repo(namespace.id, creator.id, 'api', { activeSlug: null }) });
      });
      expect(missing?.message).toMatch(/repositories_active_slug/);
      const deletedKeepsSlug = await attempt(app, async (tx) => {
        const { creator, namespace } = await projectIn(tx);
        await tx.repository.create({ data: repo(namespace.id, creator.id, 'api', { deletedAt: new Date() }) });
      });
      expect(deletedKeepsSlug?.message).toMatch(/repositories_active_slug/);
    });

    it('slugs are unique among active repositories of a namespace only', async () => {
      const duplicate = await attempt(app, async (tx) => {
        const { creator, namespace } = await projectIn(tx);
        await tx.repository.create({ data: repo(namespace.id, creator.id, 'api') });
        await tx.repository.create({ data: repo(namespace.id, creator.id, 'api') });
      });
      expect(duplicate?.message).toMatch(/Unique constraint|active_slug/);

      const afterSoftDelete = await attempt(app, async (tx) => {
        const { creator, namespace } = await projectIn(tx);
        await tx.repository.create({ data: repo(namespace.id, creator.id, 'api', { activeSlug: null, deletedAt: new Date() }) });
        await tx.repository.create({ data: repo(namespace.id, creator.id, 'api', { activeSlug: null, deletedAt: new Date() }) });
        await tx.repository.create({ data: repo(namespace.id, creator.id, 'api') });
        const other = await projectIn(tx);
        await tx.repository.create({ data: repo(other.namespace.id, other.creator.id, 'api') });
      });
      expect(afterSoftDelete).toBeUndefined();
    });
  });

  describe('memberships', () => {
    it('one membership per user and project / repository', async () => {
      const project = await attempt(app, async (tx) => {
        const { creator, project } = await projectIn(tx);
        const data = { projectId: project.id, userId: creator.id, role: 'OWNER' as const, grantedById: creator.id };
        await tx.projectMember.create({ data });
        await tx.projectMember.create({ data: { ...data, role: 'REPORTER' } });
      });
      expect(project?.message).toMatch(/Unique constraint|project_members_pkey/);

      const repository = await attempt(app, async (tx) => {
        const { creator, namespace } = await projectIn(tx);
        const r = await tx.repository.create({ data: repo(namespace.id, creator.id, 'api') });
        const data = { repositoryId: r.id, userId: creator.id, role: 'DEVELOPER' as const, grantedById: creator.id };
        await tx.repositoryMember.create({ data });
        await tx.repositoryMember.create({ data });
      });
      expect(repository?.message).toMatch(/Unique constraint|repository_members_pkey/);
    });

    it('a collaborator cannot be OWNER', async () => {
      const error = await attempt(app, (tx) =>
        tx.$executeRaw`INSERT INTO repository_members (repository_id, user_id, role, granted_by_id, updated_at)
                       VALUES (${randomUUID()}::uuid, ${randomUUID()}::uuid, 'OWNER', ${randomUUID()}::uuid, now())`,
      );
      expect(error?.message).toMatch(/invalid input value for enum "CollaboratorRole"/);
    });

    it('a membership needs an existing user', async () => {
      const error = await attempt(app, async (tx) => {
        const { creator, project } = await projectIn(tx);
        await tx.projectMember.create({ data: { projectId: project.id, userId: randomUUID(), role: 'DEVELOPER', grantedById: creator.id } });
      });
      expect(error?.message).toMatch(/Foreign key|project_members_user_id_fkey/);
    });

    it('tayyar_app can manage membership rows', async () => {
      const error = await attempt(app, async (tx) => {
        const { creator, project } = await projectIn(tx);
        const member = await userIn(tx);
        const key = { projectId_userId: { projectId: project.id, userId: member.id } };
        await tx.projectMember.create({ data: { projectId: project.id, userId: member.id, role: 'REPORTER', grantedById: creator.id } });
        await tx.projectMember.update({ where: key, data: { role: 'DEVELOPER' } });
        await tx.projectMember.delete({ where: key });
      });
      expect(error).toBeUndefined();
    });
  });
});
