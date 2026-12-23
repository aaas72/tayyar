import { Injectable } from '@nestjs/common';
import type { NotificationType } from '@tayyar/shared';
import type { Db } from '../../core/prisma/prisma.service.js';
import { EmailOutboxService } from '../email/email-outbox.service.js';
import { RepositoryReaders } from '../rbac/repository-readers.js';

export interface IssueNotification {
  type: Extract<NotificationType, `issue.${string}`>;
  repository: { id: string; label: string };
  issue: { id: string; number: number; title: string };
  actor: { id: string; username: string };
  /** already limited to users who may read the repository */
  recipients: Iterable<string>;
}

export interface CiRunNotification {
  repository: { id: string; label: string };
  run: { id: string; number: number; branch: string; title: string };
  /** limited here to active users who may read the repository */
  recipients: Iterable<string>;
}

export interface SecurityAlertNotification {
  repository: { id: string; label: string };
  /** new high and critical alerts */
  count: number;
  packages: string[];
  /** already limited to users who may manage the alerts */
  recipients: Iterable<string>;
}

export interface PullRequestNotification {
  type: NotificationType;
  repository: { id: string; label: string };
  pullRequest: { id: string; number: number; title: string };
  actor: { id: string; username: string };
  /** limited here to active users who may read the repository */
  recipients: Iterable<string>;
}

/** E-mail copy: the general setting, and for mentions also their own (ADR-070 §7). */
function wantsEmail(u: { emailNotifications: boolean; emailMentions: boolean }, type: NotificationType): boolean {
  return u.emailNotifications && (!type.endsWith('.mentioned') || u.emailMentions);
}

/**
 * Writes in-app notifications inside the caller's business transaction
 * (ADR-042 §11, not through events). The actor never notifies themselves;
 * only active users get one. The payload names repository, number, title
 * and the actor: never content or secrets.
 *
 * Kept free of other modules so RefUpdates, merges and the pull request
 * services can all use it without a module cycle.
 */
@Injectable()
export class NotificationWriter {
  constructor(
    private readonly email: EmailOutboxService,
    private readonly readers: RepositoryReaders,
  ) {}

  /**
   * Also queues an e-mail copy for users who keep e-mail notifications on
   * (ADR-048 §6), in the same transaction.
   */
  async pullRequest(tx: Db, n: PullRequestNotification): Promise<number> {
    // Authors, reviewers and earlier commenters may have lost access since:
    // they hear nothing, not even the title.
    const ids = await this.readers.ofRepository(tx, n.repository.id, [...n.recipients].filter((id) => id !== n.actor.id));
    if (ids.length === 0) return 0;
    const active = await tx.user.findMany({
      where: { id: { in: ids }, status: 'ACTIVE' },
      select: { id: true, username: true, email: true, emailNotifications: true, emailMentions: true },
    });
    if (active.length === 0) return 0;
    const payload = { repository: n.repository.label, number: n.pullRequest.number, title: n.pullRequest.title, actor: n.actor.username };
    const { count } = await tx.notification.createMany({
      data: active.map((u) => ({ userId: u.id, type: n.type, repositoryId: n.repository.id, pullRequestId: n.pullRequest.id, payload })),
    });
    if (this.email.enabled) {
      for (const u of active) {
        if (!wantsEmail(u, n.type)) continue;
        await this.email.enqueue(tx, { template: 'notification', to: u.email, recipientId: u.id, payload: { ...payload, type: n.type, username: u.username } });
      }
    }
    return count;
  }

  /** Issue notifications (ADR-058 §9): the same rules, linked to the issue. */
  async issue(tx: Db, n: IssueNotification): Promise<number> {
    const ids = [...new Set(n.recipients)].filter((id) => id !== n.actor.id);
    if (ids.length === 0) return 0;
    const active = await tx.user.findMany({
      where: { id: { in: ids }, status: 'ACTIVE' },
      select: { id: true, username: true, email: true, emailNotifications: true, emailMentions: true },
    });
    if (active.length === 0) return 0;
    const payload = { repository: n.repository.label, number: n.issue.number, title: n.issue.title, actor: n.actor.username };
    const { count } = await tx.notification.createMany({
      data: active.map((u) => ({ userId: u.id, type: n.type, repositoryId: n.repository.id, issueId: n.issue.id, payload })),
    });
    if (this.email.enabled) {
      for (const u of active) {
        if (!wantsEmail(u, n.type)) continue;
        await this.email.enqueue(tx, { template: 'notification', to: u.email, recipientId: u.id, payload: { ...payload, type: n.type, username: u.username } });
      }
    }
    return count;
  }

  /**
   * A failed CI run (ADR-060 §13). The platform is the actor, so the person
   * who pushed is told about their own push; only active users.
   */
  async ciRunFailed(tx: Db, n: CiRunNotification): Promise<number> {
    // The pusher or the PR author may have lost access since the run started.
    const ids = await this.readers.ofRepository(tx, n.repository.id, n.recipients);
    if (ids.length === 0) return 0;
    const active = await tx.user.findMany({
      where: { id: { in: ids }, status: 'ACTIVE' },
      select: { id: true, username: true, email: true, emailNotifications: true },
    });
    if (active.length === 0) return 0;
    const payload = { repository: n.repository.label, number: n.run.number, title: n.run.title, branch: n.run.branch, actor: '' };
    const { count } = await tx.notification.createMany({
      data: active.map((u) => ({ userId: u.id, type: 'ci.run_failed', repositoryId: n.repository.id, ciRunId: n.run.id, payload })),
    });
    if (this.email.enabled) {
      for (const u of active) {
        if (!u.emailNotifications) continue;
        await this.email.enqueue(tx, { template: 'notification', to: u.email, recipientId: u.id, payload: { ...payload, type: 'ci.run_failed', username: u.username } });
      }
    }
    return count;
  }

  /**
   * New high or critical dependency alerts (ADR-074 §8): one notification
   * per scan, the platform is the actor; package names only.
   */
  async securityAlerts(tx: Db, n: SecurityAlertNotification): Promise<number> {
    const ids = [...new Set(n.recipients)];
    if (ids.length === 0 || n.count === 0) return 0;
    const active = await tx.user.findMany({
      where: { id: { in: ids }, status: 'ACTIVE' },
      select: { id: true, username: true, email: true, emailNotifications: true },
    });
    if (active.length === 0) return 0;
    const shown = n.packages.slice(0, 5).join(', ');
    const title = n.packages.length > 5 ? `${shown} ve ${n.packages.length - 5} paket daha` : shown;
    const payload = { repository: n.repository.label, number: n.count, title: title.slice(0, 200), actor: '' };
    const { count } = await tx.notification.createMany({
      data: active.map((u) => ({ userId: u.id, type: 'repository.security_alert', repositoryId: n.repository.id, payload })),
    });
    if (this.email.enabled) {
      for (const u of active) {
        if (!u.emailNotifications) continue;
        await this.email.enqueue(tx, { template: 'notification', to: u.email, recipientId: u.id, payload: { ...payload, type: 'repository.security_alert', username: u.username } });
      }
    }
    return count;
  }

  /** Author, reviewers and everyone mentioned in it (ADR-070 §6): who hears about merges and closes. */
  async participants(tx: Db, pullRequestId: string): Promise<string[]> {
    const pr = await tx.pullRequest.findUniqueOrThrow({
      where: { id: pullRequestId },
      select: { authorId: true, reviewers: { select: { userId: true } }, mentions: { distinct: ['userId'], select: { userId: true } } },
    });
    return [pr.authorId, ...pr.reviewers.map((r) => r.userId), ...pr.mentions.map((m) => m.userId)];
  }
}
