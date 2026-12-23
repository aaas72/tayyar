import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import type { CreateProjectRequest, Project as ProjectDto, ProjectList, UpdateProjectRequest } from '@tayyar/shared';
import type { ClientContext } from '../../core/http/client-context.js';
import { PrismaService, type Db } from '../../core/prisma/prisma.service.js';
import { Prisma, type Project } from '../../generated/prisma/client.js';
import { AuditService } from '../audit/audit.service.js';
import { auditActorOf, type AuthContext } from '../auth/auth.decorators.js';
import { resolveAccess, type Access } from '../rbac/access-policy.js';
import { accessInfo, actorOf } from '../rbac/access.service.js';
import { assertGranted, type ResourceGrant } from '../rbac/permission.guard.js';
import type { ResolvedProject } from './project.resolver.js';

export const PROJECT_PAGE_SIZE = 50;

const toDto = (project: Project, slug: string, access: Access): ProjectDto => ({
  id: project.id,
  slug,
  name: project.name,
  description: project.description,
  createdAt: project.createdAt.toISOString(),
  access: accessInfo(access),
});

const isSystemReader = (auth: AuthContext) => auth.user.systemRole === 'ADMIN' || auth.user.systemRole === 'AUDITOR';

@Injectable()
export class ProjectsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** Projects the caller belongs to; ADMIN and AUDITOR see all (ADR-026). */
  async list(auth: AuthContext, q: string | undefined, page: number): Promise<ProjectList> {
    const where: Prisma.ProjectWhereInput = {
      deletedAt: null,
      ...(isSystemReader(auth) ? {} : { members: { some: { userId: auth.user.id } } }),
      ...(q
        ? {
            OR: [
              { name: { contains: q, mode: 'insensitive' } },
              { namespace: { path: { contains: q.toLowerCase() } } },
            ],
          }
        : {}),
    };
    const [total, rows] = await Promise.all([
      this.prisma.project.count({ where }),
      this.prisma.project.findMany({
        where,
        include: {
          namespace: { select: { path: true, _count: { select: { repositories: { where: { deletedAt: null } } } } } },
          members: { where: { userId: auth.user.id }, select: { role: true } },
          _count: { select: { members: true } },
        },
        orderBy: { namespace: { path: 'asc' } },
        skip: (page - 1) * PROJECT_PAGE_SIZE,
        take: PROJECT_PAGE_SIZE,
      }),
    ]);
    return {
      items: rows.map((p) => ({
        id: p.id,
        slug: p.namespace!.path,
        name: p.name,
        description: p.description,
        createdAt: p.createdAt.toISOString(),
        role: p.members[0]?.role ?? null,
        repoCount: p.namespace!._count.repositories,
        memberCount: p._count.members,
      })),
      page,
      pageSize: PROJECT_PAGE_SIZE,
      total,
    };
  }

  get(grant: ResourceGrant<ResolvedProject>): ProjectDto {
    return toDto(grant.resource.project, grant.resource.slug, grant.access);
  }

  /**
   * ADMIN and PROJECT_MANAGER (ADR-035). Project, namespace, first OWNER and
   * audit record in one transaction (DATABASE_DESIGN §6b.2). The first OWNER
   * is the creator unless another active user is named (ADR-038 §2).
   */
  async create(auth: AuthContext, input: CreateProjectRequest, client: ClientContext): Promise<ProjectDto> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        let owner = { id: auth.user.id, username: auth.user.username };
        if (input.ownerUsername && input.ownerUsername !== auth.user.username) {
          const named = await tx.user.findUnique({
            where: { username: input.ownerUsername },
            select: { id: true, username: true, status: true },
          });
          if (!named) throw new NotFoundException('user_not_found');
          if (named.status !== 'ACTIVE') throw new ConflictException('user_not_active');
          owner = named;
        }
        const project = await tx.project.create({
          data: { name: input.name, description: input.description ?? '', createdById: auth.user.id },
        });
        const namespace = await tx.namespace.create({ data: { path: input.slug, kind: 'PROJECT', projectId: project.id } });
        await tx.projectMember.create({ data: { projectId: project.id, userId: owner.id, role: 'OWNER', grantedById: auth.user.id } });
        await this.audit.record(tx, {
          action: 'project.created',
          actor: auditActorOf(auth),
          target: { type: 'project', id: project.id },
          namespaceId: namespace.id,
          client,
          metadata: { slug: input.slug, name: input.name, owner: owner.username },
        });
        const ctx = { kind: 'project' as const, projectId: project.id };
        const memberships = { projectRole: owner.id === auth.user.id ? ('OWNER' as const) : null, collaboratorRole: null };
        return toDto(project, input.slug, resolveAccess(actorOf(auth), ctx, memberships));
      });
    } catch (error) {
      // namespaces.path is shared with usernames and other projects (ADR-025).
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('slug_taken');
      }
      throw error;
    }
  }

  /** project.settings (OWNER): name and description; the slug never changes (ADR-039 §5). */
  async update(grant: ResourceGrant<ResolvedProject>, auth: AuthContext, input: UpdateProjectRequest, client: ClientContext): Promise<ProjectDto> {
    assertGranted(grant, 'project.settings');
    const { resource } = grant;
    const project = await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, resource.project.id);
      const updated = await tx.project.update({
        where: { id: resource.project.id },
        data: { ...(input.name !== undefined ? { name: input.name } : {}), ...(input.description !== undefined ? { description: input.description } : {}) },
      });
      await this.audit.record(tx, {
        action: 'project.updated',
        actor: auditActorOf(auth),
        target: { type: 'project', id: resource.project.id },
        namespaceId: resource.namespaceId,
        client,
        metadata: { project: resource.slug, fields: Object.keys(input).sort() },
      });
      return updated;
    });
    return toDto(project, resource.slug, grant.access);
  }

  /**
   * project.delete (OWNER; ADMIN with a reason). Only an empty project: no
   * active repository (409 project_not_empty). Soft delete; the slug stays
   * reserved (DATABASE_DESIGN §8) and Phase 4 has no project restore. The
   * row lock (FOR UPDATE) waits for repository creations holding it
   * (FOR SHARE), so the count below sees them.
   */
  async remove(grant: ResourceGrant<ResolvedProject>, auth: AuthContext, client: ClientContext): Promise<void> {
    assertGranted(grant, 'project.delete');
    const { resource } = grant;
    await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, resource.project.id);
      const active = await tx.repository.count({ where: { namespaceId: resource.namespaceId, deletedAt: null } });
      if (active > 0) throw new ConflictException('project_not_empty');
      await tx.project.update({ where: { id: resource.project.id }, data: { deletedAt: this.clock.now() } });
      const override = grant.override;
      await this.audit.record(tx, {
        action: 'project.deleted',
        actor: auditActorOf(auth),
        target: { type: 'project', id: resource.project.id },
        namespaceId: resource.namespaceId,
        adminOverride: override !== null,
        client,
        metadata: { project: resource.slug, ...(override ? { reason: override.reason } : {}) },
      });
    });
  }

  /** Locks a live project row; one deleted meanwhile is not found. */
  private async lock(tx: Db, id: string): Promise<void> {
    const [row] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM projects WHERE id = ${id}::uuid AND deleted_at IS NULL FOR UPDATE`;
    if (!row) throw new NotFoundException('not_found');
  }
}
