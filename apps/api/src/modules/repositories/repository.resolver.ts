import { Injectable } from '@nestjs/common';
import { RepoSlugSchema, USERNAME_PATTERN } from '@tayyar/shared';
import type { Request } from 'express';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import type { Repository } from '../../generated/prisma/client.js';
import type { ResolvedResource, ResourceResolver } from '../rbac/permission.guard.js';

export interface ResolvedRepository extends ResolvedResource {
  ctx: {
    kind: 'repository';
    repositoryId: string;
    namespaceKind: 'USER' | 'PROJECT';
    ownerUserId: string | null;
    projectId: string | null;
    isArchived: boolean;
  };
  repository: Repository;
  namespacePath: string;
}

/**
 * `:namespace/:repo` → repository (SYSTEM_ARCHITECTURE §5.3/5). Soft-deleted
 * repositories and repositories of a deleted project are not found. Route values are only compared, never used as paths.
 */
@Injectable()
export class RepositoryResolver implements ResourceResolver<ResolvedRepository> {
  constructor(private readonly prisma: PrismaService) {}

  resolve(req: Request): Promise<ResolvedRepository | null> {
    return this.byPath(req.params.namespace, req.params.repo);
  }

  /** By id (hooks, SSH): same rules as byPath. */
  async byId(id: string): Promise<ResolvedRepository | null> {
    const repository = await this.prisma.repository.findUnique({
      where: { id },
      include: { namespace: { include: { project: { select: { deletedAt: true } } } } },
    });
    if (!repository || repository.deletedAt || repository.namespace.project?.deletedAt) return null;
    const { namespace, ...row } = repository;
    return this.toResolved(row, namespace, namespace.path);
  }

  async byPath(namespacePath: unknown, slug: unknown): Promise<ResolvedRepository | null> {
    if (typeof namespacePath !== 'string' || !USERNAME_PATTERN.test(namespacePath)) return null;
    if (!RepoSlugSchema.safeParse(slug).success) return null;
    const namespace = await this.prisma.namespace.findUnique({
      where: { path: namespacePath },
      include: { project: { select: { deletedAt: true } } },
    });
    if (!namespace || namespace.project?.deletedAt) return null;
    const repository = await this.prisma.repository.findUnique({
      where: { namespaceId_activeSlug: { namespaceId: namespace.id, activeSlug: slug as string } },
    });
    if (!repository || repository.deletedAt) return null;
    return this.toResolved(repository, namespace, namespacePath);
  }

  private toResolved(
    repository: Repository,
    namespace: { id: string; kind: 'USER' | 'PROJECT'; userId: string | null; projectId: string | null },
    namespacePath: string,
  ): ResolvedRepository {
    return {
      ctx: {
        kind: 'repository',
        repositoryId: repository.id,
        namespaceKind: namespace.kind,
        ownerUserId: namespace.userId,
        projectId: namespace.projectId,
        isArchived: repository.isArchived,
      },
      namespaceId: namespace.id,
      label: `${namespacePath}/${repository.slug}`,
      repository,
      namespacePath,
    };
  }
}
