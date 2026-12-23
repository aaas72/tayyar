import { Injectable } from '@nestjs/common';
import type { Db } from '../../core/prisma/prisma.service.js';
import { decide, type Actor, type ResourceContext } from '../rbac/access-policy.js';
import { AccessService } from '../rbac/access.service.js';
import { RepositoryReaders } from '../rbac/repository-readers.js';

/**
 * Who may still read a repository, for issue notifications and assignees
 * (ADR-058 §5, §9): suspended users and users who lost access hear nothing.
 */
@Injectable()
export class IssueAccess {
  constructor(
    private readonly access: AccessService,
    private readonly readersOf: RepositoryReaders,
  ) {}

  async contextOf(db: Db, repositoryId: string): Promise<ResourceContext> {
    return this.readersOf.contextOf(db, repositoryId);
  }

  /** The given users that are active and may read the repository (system readers included). */
  async readers(db: Db, ctx: ResourceContext, userIds: Iterable<string>): Promise<string[]> {
    return this.readersOf.readers(db, ctx, userIds);
  }

  /**
   * May be assigned: active, and reads the repository through ownership or
   * a membership (REPORTER and up, collaborators included), not only as
   * ADMIN or AUDITOR.
   */
  async assignable(ctx: ResourceContext, user: { id: string; systemRole: Actor['systemRole']; status: string }): Promise<boolean> {
    if (user.status !== 'ACTIVE') return false;
    const access = await this.access.resolve({ userId: user.id, systemRole: user.systemRole }, ctx);
    return access.role !== null && decide(access, 'repository.read') === 'allow';
  }
}
