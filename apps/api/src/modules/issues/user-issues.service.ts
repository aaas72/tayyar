import { Injectable } from '@nestjs/common';
import { ISSUE_PAGE_SIZE, type UserIssueList } from '@tayyar/shared';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { decide, type Actor } from '../rbac/access-policy.js';
import { AccessService } from '../rbac/access.service.js';
import { RepositoryResolver } from '../repositories/repository.resolver.js';
import { toIssueDto, WITH_RELATIONS } from './issue-support.js';

/**
 * The caller's issues across repositories (dashboard "Bana atananlar",
 * ADR-058 §12): only repositories the user can still read, access checked
 * on every request like notifications.
 */
@Injectable()
export class UserIssuesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly repos: RepositoryResolver,
    private readonly access: AccessService,
  ) {}

  async list(actor: Actor, filter: 'assigned' | 'created', state: 'open' | 'closed', page: number): Promise<UserIssueList> {
    const mine: Prisma.IssueWhereInput = filter === 'assigned' ? { assignees: { some: { userId: actor.userId } } } : { authorId: actor.userId };
    const base: Prisma.IssueWhereInput = { ...mine, state: state === 'open' ? 'OPEN' : 'CLOSED' };
    const groups = await this.prisma.issue.groupBy({ by: ['repositoryId'], where: base });
    const labels = new Map<string, string>();
    for (const { repositoryId } of groups) {
      const repo = await this.repos.byId(repositoryId);
      if (repo && decide(await this.access.resolve(actor, repo.ctx), 'repository.read') === 'allow') labels.set(repositoryId, repo.label);
    }
    const where: Prisma.IssueWhereInput = { ...base, repositoryId: { in: [...labels.keys()] } };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.issue.findMany({ where, include: WITH_RELATIONS, orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * ISSUE_PAGE_SIZE, take: ISSUE_PAGE_SIZE }),
      this.prisma.issue.count({ where }),
    ]);
    return {
      items: rows.map((r) => {
        const { body: _body, ...rest } = toIssueDto(r);
        return { ...rest, repository: labels.get(r.repositoryId)! };
      }),
      page,
      pageSize: ISSUE_PAGE_SIZE,
      total,
    };
  }
}
