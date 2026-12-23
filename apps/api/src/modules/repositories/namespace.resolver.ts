import { Injectable } from '@nestjs/common';
import { USERNAME_PATTERN } from '@tayyar/shared';
import type { Request } from 'express';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import type { ResolvedResource, ResourceResolver } from '../rbac/permission.guard.js';

export interface ResolvedNamespace extends ResolvedResource {
  ctx: { kind: 'namespace'; namespaceKind: 'USER' | 'PROJECT'; ownerUserId: string | null; projectId: string | null };
  path: string;
}

/**
 * `:namespace` → the place a repository is created in (Phase 4). A deleted
 * project's namespace is not found; the path stays reserved (ADR-039 §5).
 */
@Injectable()
export class NamespaceResolver implements ResourceResolver<ResolvedNamespace> {
  constructor(private readonly prisma: PrismaService) {}

  resolve(req: Request): Promise<ResolvedNamespace | null> {
    return this.byPath(req.params.namespace);
  }

  async byPath(path: unknown): Promise<ResolvedNamespace | null> {
    if (typeof path !== 'string' || !USERNAME_PATTERN.test(path)) return null;
    const namespace = await this.prisma.namespace.findUnique({
      where: { path },
      include: { project: { select: { deletedAt: true } } },
    });
    if (!namespace || namespace.project?.deletedAt) return null;
    return {
      ctx: { kind: 'namespace', namespaceKind: namespace.kind, ownerUserId: namespace.userId, projectId: namespace.projectId },
      namespaceId: namespace.id,
      label: path,
      path,
    };
  }
}
