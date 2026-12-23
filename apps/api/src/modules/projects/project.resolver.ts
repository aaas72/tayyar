import { Injectable } from '@nestjs/common';
import { USERNAME_PATTERN } from '@tayyar/shared';
import type { Request } from 'express';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import type { Project } from '../../generated/prisma/client.js';
import type { ResolvedResource, ResourceResolver } from '../rbac/permission.guard.js';

export interface ResolvedProject extends ResolvedResource {
  ctx: { kind: 'project'; projectId: string };
  project: Project;
  slug: string;
}

/** `:slug` → project (SYSTEM_ARCHITECTURE §5.3/5). Soft-deleted projects are not found. */
@Injectable()
export class ProjectResolver implements ResourceResolver<ResolvedProject> {
  constructor(private readonly prisma: PrismaService) {}

  resolve(req: Request): Promise<ResolvedProject | null> {
    return this.bySlug(req.params.slug);
  }

  async bySlug(slug: unknown): Promise<ResolvedProject | null> {
    // Malformed input never reaches the database and looks like "not found".
    if (typeof slug !== 'string' || !USERNAME_PATTERN.test(slug)) return null;
    const namespace = await this.prisma.namespace.findUnique({ where: { path: slug }, include: { project: true } });
    const project = namespace?.kind === 'PROJECT' ? namespace.project : null;
    if (!namespace || !project || project.deletedAt) return null;
    return { ctx: { kind: 'project', projectId: project.id }, namespaceId: namespace.id, label: slug, project, slug };
  }
}
