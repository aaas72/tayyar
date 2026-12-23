import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { NOTIFICATION_PAGE_SIZE, type Notification, type NotificationCount, type NotificationList, type NotificationType } from '@tayyar/shared';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { decide, type Actor } from '../rbac/access-policy.js';
import { AccessService } from '../rbac/access.service.js';
import { RepositoryResolver } from '../repositories/repository.resolver.js';

const WITH_TARGET = {
  repository: { select: { slug: true, namespace: { select: { path: true } } } },
  pullRequest: { select: { number: true, title: true } },
  issue: { select: { number: true, title: true } },
} as const;
type Row = Prisma.NotificationGetPayload<{ include: typeof WITH_TARGET }>;

/**
 * The caller's notifications (ADR-042 §11). Listing and counting only
 * include repositories the user can still read: access is checked again on
 * every read, so losing a membership hides them without deleting anything.
 */
@Injectable()
export class NotificationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly repos: RepositoryResolver,
    private readonly access: AccessService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async list(actor: Actor, filter: 'unread' | 'all', page: number): Promise<NotificationList> {
    const where = await this.visible(actor, filter);
    const [rows, total] = await Promise.all([
      this.prisma.notification.findMany({
        where,
        include: WITH_TARGET,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * NOTIFICATION_PAGE_SIZE,
        take: NOTIFICATION_PAGE_SIZE,
      }),
      this.prisma.notification.count({ where }),
    ]);
    return { items: rows.map(toDto), page, pageSize: NOTIFICATION_PAGE_SIZE, total };
  }

  async count(actor: Actor): Promise<NotificationCount> {
    return { unread: await this.prisma.notification.count({ where: await this.visible(actor, 'unread') }) };
  }

  async markRead(userId: string, id: string): Promise<void> {
    const { count } = await this.prisma.notification.updateMany({ where: { id, userId, readAt: null }, data: { readAt: this.clock.now() } });
    if (count === 0 && !(await this.prisma.notification.findFirst({ where: { id, userId }, select: { id: true } }))) {
      throw new NotFoundException('notification_not_found');
    }
  }

  async markAllRead(userId: string): Promise<void> {
    await this.prisma.notification.updateMany({ where: { userId, readAt: null }, data: { readAt: this.clock.now() } });
  }

  /** The user's notifications in repositories they may still read. */
  private async visible(actor: Actor, filter: 'unread' | 'all'): Promise<Prisma.NotificationWhereInput> {
    const base: Prisma.NotificationWhereInput = { userId: actor.userId, ...(filter === 'unread' ? { readAt: null } : {}) };
    const groups = await this.prisma.notification.groupBy({ by: ['repositoryId'], where: base });
    const readable: string[] = [];
    for (const { repositoryId } of groups) {
      if (!repositoryId) continue;
      const repo = await this.repos.byId(repositoryId);
      if (repo && decide(await this.access.resolve(actor, repo.ctx), 'repository.read') === 'allow') readable.push(repositoryId);
    }
    return { ...base, repositoryId: { in: readable } };
  }
}

function toDto(row: Row): Notification {
  const payload = row.payload as { actor?: unknown; title?: unknown; number?: unknown };
  return {
    id: row.id,
    type: row.type as NotificationType,
    repository: row.repository ? `${row.repository.namespace.path}/${row.repository.slug}` : '',
    subject: {
      kind:
        row.type === 'repository.security_alert'
          ? 'security'
          : row.ciRunId !== null || row.type.startsWith('ci.')
            ? 'ci_run'
            : row.issueId !== null || row.type.startsWith('issue.')
              ? 'issue'
              : 'pull_request',
      number: (row.pullRequest ?? row.issue)?.number ?? (typeof payload.number === 'number' ? payload.number : 0),
      title: (row.pullRequest ?? row.issue)?.title ?? (typeof payload.title === 'string' ? payload.title : ''),
    },
    actor: typeof payload.actor === 'string' ? payload.actor : '',
    readAt: row.readAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}
