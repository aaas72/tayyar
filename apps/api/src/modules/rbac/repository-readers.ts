import { Injectable } from '@nestjs/common';
import type { Db } from '../../core/prisma/prisma.service.js';
import { decide, type ResourceContext } from './access-policy.js';
import { AccessService } from './access.service.js';

/**
 * Who may still read a repository, for notifications (ADR-058 §9): suspended
 * users and users who lost access hear nothing, not even the title.
 */
@Injectable()
export class RepositoryReaders {
  constructor(private readonly access: AccessService) {}

  async contextOf(db: Db, repositoryId: string): Promise<ResourceContext> {
    const repo = await db.repository.findUniqueOrThrow({
      where: { id: repositoryId },
      select: { isArchived: true, namespace: { select: { kind: true, userId: true, projectId: true } } },
    });
    return {
      kind: 'repository',
      repositoryId,
      namespaceKind: repo.namespace.kind,
      ownerUserId: repo.namespace.userId,
      projectId: repo.namespace.projectId,
      isArchived: repo.isArchived,
    };
  }

  /** The given users that are active and may read the repository (system readers included). */
  async readers(db: Db, ctx: ResourceContext, userIds: Iterable<string>): Promise<string[]> {
    const ids = [...new Set(userIds)];
    if (ids.length === 0) return [];
    const users = await db.user.findMany({ where: { id: { in: ids }, status: 'ACTIVE' }, select: { id: true, systemRole: true } });
    const out: string[] = [];
    for (const u of users) {
      if (decide(await this.access.resolve({ userId: u.id, systemRole: u.systemRole }, ctx), 'repository.read') === 'allow') out.push(u.id);
    }
    return out;
  }

  /** The same, by repository id; nobody reads a deleted repository or one of a deleted project. */
  async ofRepository(db: Db, repositoryId: string, userIds: Iterable<string>): Promise<string[]> {
    const ids = [...new Set(userIds)];
    if (ids.length === 0) return [];
    const live = await db.repository.count({ where: { id: repositoryId, deletedAt: null, OR: [{ namespace: { projectId: null } }, { namespace: { project: { deletedAt: null } } }] } });
    if (live === 0) return [];
    return this.readers(db, await this.contextOf(db, repositoryId), ids);
  }
}
