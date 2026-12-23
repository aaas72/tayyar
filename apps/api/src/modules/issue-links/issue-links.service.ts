import { Inject, Injectable } from '@nestjs/common';
import { closingIssueNumbers } from '@tayyar/shared';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import type { ClientContext } from '../../core/http/client-context.js';
import type { Db } from '../../core/prisma/prisma.service.js';
import { AuditService, type AuditActor } from '../audit/audit.service.js';
import { NotificationWriter } from '../notifications/notification-writer.js';
import { IssueAccess } from './issue-access.js';

export interface MergedPull {
  repository: { id: string; namespaceId: string; label: string };
  pullRequest: { id: string; number: number; targetBranch: string };
  /** who merged: the web user or the pusher */
  actor: Extract<AuditActor, { id: string }>;
  client?: ClientContext;
}

/**
 * "closes #N" (ADR-058 §6). Pull request create and edit rewrite the links;
 * the web merge and a merge detected from a push both close the linked
 * issues, inside their own transaction, only when the target is the
 * default branch. Only issues of the same repository are linked; pull
 * request numbers in the text are ignored.
 */
@Injectable()
export class IssueLinksService {
  constructor(
    private readonly audit: AuditService,
    private readonly notifications: NotificationWriter,
    private readonly access: IssueAccess,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** Replaces the links of a pull request from its description; new links get a `referenced` event. */
  async sync(tx: Db, pr: { id: string; repositoryId: string; number: number; body: string }, actorId: string): Promise<void> {
    const numbers = closingIssueNumbers(pr.body);
    const issues = numbers.length === 0 ? [] : await tx.issue.findMany({ where: { repositoryId: pr.repositoryId, number: { in: numbers } }, select: { id: true } });
    const wanted = new Set(issues.map((i) => i.id));
    const current = await tx.pullRequestIssueLink.findMany({ where: { pullRequestId: pr.id }, select: { issueId: true } });
    const have = new Set(current.map((l) => l.issueId));
    const removed = [...have].filter((id) => !wanted.has(id));
    const added = [...wanted].filter((id) => !have.has(id));
    if (removed.length > 0) await tx.pullRequestIssueLink.deleteMany({ where: { pullRequestId: pr.id, issueId: { in: removed } } });
    if (added.length === 0) return;
    await tx.pullRequestIssueLink.createMany({ data: added.map((issueId) => ({ pullRequestId: pr.id, issueId })) });
    await tx.issueEvent.createMany({ data: added.map((issueId) => ({ issueId, actorId, type: 'referenced', metadata: { pull: pr.number } })) });
  }

  /** Closes the open issues a merged pull request links to, when it was merged into the default branch. */
  async closeForMerged(tx: Db, m: MergedPull): Promise<number[]> {
    const repo = await tx.repository.findUniqueOrThrow({ where: { id: m.repository.id }, select: { defaultBranch: true } });
    if (m.pullRequest.targetBranch !== repo.defaultBranch) return [];
    const links = await tx.pullRequestIssueLink.findMany({
      where: { pullRequestId: m.pullRequest.id, issue: { state: 'OPEN' } },
      include: { issue: { include: { assignees: { select: { userId: true } } } } },
      orderBy: { issue: { number: 'asc' } },
    });
    if (links.length === 0) return [];
    const now = this.clock.now();
    const ctx = await this.access.contextOf(tx, m.repository.id);
    const closed: number[] = [];
    for (const { issue } of links) {
      const { count } = await tx.issue.updateMany({
        where: { id: issue.id, state: 'OPEN' },
        data: { state: 'CLOSED', closeReason: 'COMPLETED', closedAt: now, closedById: m.actor.id },
      });
      if (count === 0) continue;
      closed.push(issue.number);
      await tx.issueEvent.create({ data: { issueId: issue.id, actorId: m.actor.id, type: 'closed_by_pull_request', metadata: { pull: m.pullRequest.number, reason: 'completed' } } });
      await this.audit.record(tx, {
        action: 'issue.closed',
        actor: m.actor,
        target: { type: 'issue', id: issue.id },
        namespaceId: m.repository.namespaceId,
        repositoryId: m.repository.id,
        client: m.client,
        metadata: { repository: m.repository.label, number: issue.number, reason: 'completed', pull: m.pullRequest.number },
      });
      await this.notifications.issue(tx, {
        type: 'issue.closed',
        repository: { id: m.repository.id, label: m.repository.label },
        issue,
        actor: { id: m.actor.id, username: m.actor.username },
        recipients: await this.access.readers(tx, ctx, [issue.authorId, ...issue.assignees.map((a) => a.userId)]),
      });
    }
    return closed;
  }
}
