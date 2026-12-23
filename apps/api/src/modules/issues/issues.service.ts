import { ConflictException, ForbiddenException, Inject, Injectable, UnprocessableEntityException } from '@nestjs/common';
import {
  ISSUE_PAGE_SIZE,
  type CreateIssue,
  type IssueCloseReason,
  type IssueDetail,
  type IssueList,
  type IssueListQuery,
  type IssueListQuerySchema,
  type IssueViewer,
  type UpdateIssue,
} from '@tayyar/shared';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import type { ClientContext } from '../../core/http/client-context.js';
import { PrismaService, type Db } from '../../core/prisma/prisma.service.js';
import type { Issue, Prisma } from '../../generated/prisma/client.js';
import { AuditService, type AuditAction } from '../audit/audit.service.js';
import { auditActorOf, type AuthContext } from '../auth/auth.decorators.js';
import { IssueAccess } from '../issue-links/issue-access.js';
import { MentionService } from '../mentions/mention.service.js';
import { NotificationWriter } from '../notifications/notification-writer.js';
import { assertGranted } from '../rbac/permission.guard.js';
import { assertIssueRate, findIssue, has, lockRepository, sameName, toIssueDto, WITH_RELATIONS, type Grant, type IssueWithRelations } from './issue-support.js';

type ListQuery = z.infer<typeof IssueListQuerySchema>;

const ORDER: Record<NonNullable<IssueListQuery['sort']>, Prisma.IssueOrderByWithRelationInput[]> = {
  newest: [{ number: 'desc' }],
  oldest: [{ number: 'asc' }],
  updated: [{ updatedAt: 'desc' }, { number: 'desc' }],
  comments: [{ commentCount: 'desc' }, { number: 'desc' }],
};

/**
 * Issue lifecycle (ADR-058 §1–5, §7–10): list, create, detail, edit,
 * close/reopen, labels and assignees. The guard decided repository.read
 * (issue.create, issue.triage where the route says so); rules that depend
 * on the author are checked here. Every write takes the repository row
 * lock and writes its events, audit and notifications in the same
 * transaction.
 */
@Injectable()
export class IssuesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationWriter,
    private readonly access: IssueAccess,
    private readonly mentions: MentionService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async list(grant: Grant, q: ListQuery): Promise<IssueList> {
    const repositoryId = grant.resource.repository.id;
    const filters: Prisma.IssueWhereInput[] = [{ repositoryId }];
    if (q.labels && q.labels.length > 0) {
      const known = await this.prisma.label.findMany({ where: { repositoryId }, select: { id: true, name: true } });
      for (const name of q.labels) {
        const label = known.find((l) => sameName(l.name, name));
        // An unknown label matches nothing.
        filters.push(label ? { labels: { some: { labelId: label.id } } } : { id: { in: [] } });
      }
    }
    if (q.assignee === 'none') filters.push({ assignees: { none: {} } });
    else if (q.assignee) filters.push({ assignees: { some: { user: { username: q.assignee } } } });
    if (q.author) filters.push({ author: { username: q.author } });
    // contains becomes ILIKE '%…%': the user's text is matched literally.
    if (q.q) filters.push({ title: { contains: q.q.replace(/[\\%_]/g, '\\$&'), mode: 'insensitive' } });
    const base: Prisma.IssueWhereInput = { AND: filters };
    const where: Prisma.IssueWhereInput = q.state === 'all' ? base : { AND: [...filters, { state: q.state === 'open' ? 'OPEN' : 'CLOSED' }] };
    const [items, total, open, closed] = await this.prisma.$transaction([
      this.prisma.issue.findMany({ where, include: WITH_RELATIONS, orderBy: ORDER[q.sort], skip: (q.page - 1) * ISSUE_PAGE_SIZE, take: ISSUE_PAGE_SIZE }),
      this.prisma.issue.count({ where }),
      this.prisma.issue.count({ where: { AND: [...filters, { state: 'OPEN' }] } }),
      this.prisma.issue.count({ where: { AND: [...filters, { state: 'CLOSED' }] } }),
    ]);
    return {
      items: items.map((i) => {
        const { body: _body, ...rest } = toIssueDto(i);
        return rest;
      }),
      page: q.page,
      pageSize: ISSUE_PAGE_SIZE,
      total,
      counts: { open, closed },
    };
  }

  /** Labels and assignees at creation need issue.triage, like changing them later. */
  async create(grant: Grant, auth: AuthContext, input: Required<CreateIssue>, client: ClientContext): Promise<IssueDetail> {
    assertGranted(grant, 'issue.create');
    if ((input.labels.length > 0 || input.assignees.length > 0) && !has(grant, 'issue.triage')) throw new ForbiddenException('insufficient_permission');
    const assignees = await this.assigneesFor(grant, input.assignees);
    this.mentions.check(input.body);
    const repositoryId = grant.resource.repository.id;
    const number = await this.prisma.$transaction(async (tx) => {
      await lockRepository(tx, repositoryId);
      await assertIssueRate(tx, auth.user.id);
      const labels = await this.labelsFor(tx, repositoryId, input.labels);
      // The counter shared with pull requests, under the row lock (ADR-058 §2).
      const [{ number: next }] = await tx.$queryRaw<{ number: number }[]>`
        UPDATE repositories SET next_number = next_number + 1
        WHERE id = ${repositoryId}::uuid RETURNING next_number - 1 AS number`;
      const issue = await tx.issue.create({ data: { repositoryId, number: next, title: input.title, body: input.body, authorId: auth.user.id } });
      if (labels.length > 0) {
        await tx.issueLabel.createMany({ data: labels.map((l) => ({ issueId: issue.id, labelId: l.id })) });
        await this.events(tx, issue.id, auth, labels.map((l) => ['labeled', { label: l.name, color: l.color }]));
      }
      if (assignees.length > 0) {
        await tx.issueAssignee.createMany({ data: assignees.map((u) => ({ issueId: issue.id, userId: u.id, assignedById: auth.user.id })) });
        await this.events(tx, issue.id, auth, assignees.map((u) => ['assigned', { user: u.username }]));
      }
      await this.record(tx, grant, auth, 'issue.created', issue, client, labels.length > 0 || assignees.length > 0 ? { labels: labels.length, assignees: assignees.length } : {});
      await this.notify(tx, grant, auth, 'issue.assigned', issue, assignees.map((u) => u.id));
      await this.mentions.record(tx, grant, { thread: { kind: 'issue', id: issue.id, number: next, title: issue.title }, source: { kind: 'body' }, actor: actorOf(auth), text: issue.body });
      return next;
    });
    return this.detail(grant, auth, number);
  }

  async detail(grant: Grant, auth: AuthContext, number: number): Promise<IssueDetail> {
    const { id } = await findIssue(this.prisma, grant, number);
    const issue = await this.prisma.issue.findUniqueOrThrow({ where: { id }, include: WITH_RELATIONS });
    const links = await this.prisma.pullRequestIssueLink.findMany({
      where: { issueId: id },
      include: { pullRequest: { select: { number: true, title: true, state: true } } },
      orderBy: { pullRequest: { number: 'asc' } },
    });
    const assignees = [];
    for (const a of issue.assignees) {
      assignees.push({ username: a.user.username, displayName: a.user.displayName, active: await this.access.assignable(grant.resource.ctx, a.user) });
    }
    return {
      ...toIssueDto(issue),
      assignees,
      pullRequests: links.map(({ pullRequest: p }) => ({ number: p.number, title: p.title, state: p.state === 'OPEN' ? 'open' : p.state === 'MERGED' ? 'merged' : 'closed' })),
      viewer: this.viewer(grant, auth, issue),
    };
  }

  async update(grant: Grant, auth: AuthContext, number: number, change: UpdateIssue, client: ClientContext): Promise<IssueDetail> {
    if (change.body !== undefined) this.mentions.check(change.body);
    await this.prisma.$transaction(async (tx) => {
      await lockRepository(tx, grant.resource.repository.id);
      const issue = await findIssue(tx, grant, number);
      if (!this.canEdit(grant, auth, issue)) throw new ForbiddenException('insufficient_permission');
      const data: Prisma.IssueUpdateInput = {};
      const fields: string[] = [];
      if (change.title !== undefined && change.title !== issue.title) {
        data.title = change.title;
        fields.push('title');
        await this.events(tx, issue.id, auth, [['title_changed', { from: issue.title, to: change.title }]]);
      }
      if (change.body !== undefined && change.body !== issue.body) {
        data.body = change.body;
        fields.push('body');
      }
      if (fields.length === 0) return;
      const updated = await tx.issue.update({ where: { id: issue.id }, data });
      // User content stays out of the audit log: the fields, not the text.
      await this.record(tx, grant, auth, 'issue.updated', issue, client, { fields });
      // only names new to the body are told (ADR-070 §3)
      if (fields.includes('body')) {
        await this.mentions.record(tx, grant, { thread: { kind: 'issue', id: issue.id, number: issue.number, title: updated.title }, source: { kind: 'body' }, actor: actorOf(auth), text: updated.body });
      }
    });
    return this.detail(grant, auth, number);
  }

  async close(grant: Grant, auth: AuthContext, number: number, reason: IssueCloseReason, client: ClientContext): Promise<IssueDetail> {
    await this.prisma.$transaction(async (tx) => {
      await lockRepository(tx, grant.resource.repository.id);
      const issue = await findIssue(tx, grant, number);
      if (!this.canEdit(grant, auth, issue)) throw new ForbiddenException('insufficient_permission');
      if (issue.state !== 'OPEN') throw new ConflictException('issue_not_open');
      await tx.issue.update({
        where: { id: issue.id },
        data: { state: 'CLOSED', closeReason: reason === 'completed' ? 'COMPLETED' : 'NOT_PLANNED', closedAt: this.clock.now(), closedById: auth.user.id },
      });
      await this.events(tx, issue.id, auth, [['closed', { reason }]]);
      await this.record(tx, grant, auth, 'issue.closed', issue, client, { reason });
      await this.notify(tx, grant, auth, 'issue.closed', issue, await this.participants(tx, issue.id));
    });
    return this.detail(grant, auth, number);
  }

  async reopen(grant: Grant, auth: AuthContext, number: number, client: ClientContext): Promise<IssueDetail> {
    await this.prisma.$transaction(async (tx) => {
      await lockRepository(tx, grant.resource.repository.id);
      const issue = await findIssue(tx, grant, number);
      if (!this.canEdit(grant, auth, issue)) throw new ForbiddenException('insufficient_permission');
      if (issue.state !== 'CLOSED') throw new ConflictException('issue_not_closed');
      await tx.issue.update({ where: { id: issue.id }, data: { state: 'OPEN', closeReason: null, closedAt: null, closedById: null } });
      await this.events(tx, issue.id, auth, [['reopened', {}]]);
      await this.record(tx, grant, auth, 'issue.reopened', issue, client, {});
      await this.notify(tx, grant, auth, 'issue.reopened', issue, await this.participants(tx, issue.id));
    });
    return this.detail(grant, auth, number);
  }

  /** Replaces the labels (issue.triage). Timeline only, no audit (ADR-058 §8). */
  async setLabels(grant: Grant, auth: AuthContext, number: number, names: string[]): Promise<IssueDetail> {
    assertGranted(grant, 'issue.triage');
    await this.prisma.$transaction(async (tx) => {
      const repositoryId = grant.resource.repository.id;
      await lockRepository(tx, repositoryId);
      const issue = await findIssue(tx, grant, number);
      const wanted = await this.labelsFor(tx, repositoryId, names);
      const current = await tx.issueLabel.findMany({ where: { issueId: issue.id }, include: { label: true } });
      const added = wanted.filter((l) => !current.some((c) => c.labelId === l.id));
      const removed = current.filter((c) => !wanted.some((l) => l.id === c.labelId));
      if (added.length === 0 && removed.length === 0) return;
      if (removed.length > 0) await tx.issueLabel.deleteMany({ where: { issueId: issue.id, labelId: { in: removed.map((r) => r.labelId) } } });
      if (added.length > 0) await tx.issueLabel.createMany({ data: added.map((l) => ({ issueId: issue.id, labelId: l.id })) });
      await this.events(tx, issue.id, auth, [
        ...added.map((l) => ['labeled', { label: l.name, color: l.color }] as const),
        ...removed.map((r) => ['unlabeled', { label: r.label.name, color: r.label.color }] as const),
      ]);
      await tx.issue.update({ where: { id: issue.id }, data: { updatedAt: this.clock.now() } });
    });
    return this.detail(grant, auth, number);
  }

  /** Replaces the assignees (issue.triage); new assignees are notified. */
  async setAssignees(grant: Grant, auth: AuthContext, number: number, usernames: string[]): Promise<IssueDetail> {
    assertGranted(grant, 'issue.triage');
    const current = await this.prisma.issueAssignee.findMany({
      where: { issue: { repositoryId: grant.resource.repository.id, number } },
      include: { user: { select: { username: true } } },
    });
    // Assignees that stay need not be assignable any more (ADR-058 §5): only new ones are checked.
    const kept = current.filter((c) => usernames.includes(c.user.username));
    const added = await this.assigneesFor(grant, usernames.filter((u) => !kept.some((k) => k.user.username === u)));
    await this.prisma.$transaction(async (tx) => {
      await lockRepository(tx, grant.resource.repository.id);
      const issue = await findIssue(tx, grant, number);
      const now = await tx.issueAssignee.findMany({ where: { issueId: issue.id }, include: { user: { select: { username: true } } } });
      const removed = now.filter((c) => !usernames.includes(c.user.username));
      const fresh = added.filter((u) => !now.some((c) => c.userId === u.id));
      if (removed.length === 0 && fresh.length === 0) return;
      if (removed.length > 0) await tx.issueAssignee.deleteMany({ where: { issueId: issue.id, userId: { in: removed.map((r) => r.userId) } } });
      if (fresh.length > 0) await tx.issueAssignee.createMany({ data: fresh.map((u) => ({ issueId: issue.id, userId: u.id, assignedById: auth.user.id })) });
      await this.events(tx, issue.id, auth, [
        ...fresh.map((u) => ['assigned', { user: u.username }] as const),
        ...removed.map((r) => ['unassigned', { user: r.user.username }] as const),
      ]);
      await tx.issue.update({ where: { id: issue.id }, data: { updatedAt: this.clock.now() } });
      await this.notify(tx, grant, auth, 'issue.assigned', issue, fresh.map((u) => u.id));
    });
    return this.detail(grant, auth, number);
  }

  // --- rules (ADR-058 §3) ---------------------------------------------------------

  /** Title, body, close, reopen: the author while they may still open issues, or issue.triage. */
  private canEdit(grant: Grant, auth: AuthContext, issue: Issue): boolean {
    if (grant.resource.repository.isArchived) return false;
    return (issue.authorId === auth.user.id && has(grant, 'issue.create')) || has(grant, 'issue.triage');
  }

  private viewer(grant: Grant, auth: AuthContext, issue: IssueWithRelations): IssueViewer {
    const edit = this.canEdit(grant, auth, issue);
    return {
      canEdit: edit,
      canClose: edit && issue.state === 'OPEN',
      canReopen: edit && issue.state === 'CLOSED',
      canComment: has(grant, 'comment.create'),
      canTriage: has(grant, 'issue.triage'),
    };
  }

  // --- helpers -------------------------------------------------------------------

  /** Labels by name (case-insensitive); 422 label_not_found names the missing ones. */
  private async labelsFor(tx: Db, repositoryId: string, names: string[]): Promise<{ id: string; name: string; color: string }[]> {
    if (names.length === 0) return [];
    // Few per repository: matched here, so no pattern characters reach the database.
    const known = await tx.label.findMany({ where: { repositoryId }, select: { id: true, name: true, color: true } });
    const found = names.map((n) => known.find((l) => sameName(l.name, n)));
    const missing = names.filter((_, i) => !found[i]);
    if (missing.length > 0) throw new UnprocessableEntityException({ statusCode: 422, error: 'Unprocessable Entity', message: 'label_not_found', labels: missing });
    return [...new Map(found.map((l) => [l!.id, l!])).values()];
  }

  /** Active users who read the repository through a role (ADR-058 §5); 422 names the others. */
  private async assigneesFor(grant: Grant, usernames: string[]): Promise<{ id: string; username: string }[]> {
    if (usernames.length === 0) return [];
    const users = await this.prisma.user.findMany({ where: { username: { in: usernames } }, select: { id: true, username: true, status: true, systemRole: true } });
    const rejected = usernames.filter((u) => !users.some((x) => x.username === u));
    for (const u of users) if (!(await this.access.assignable(grant.resource.ctx, u))) rejected.push(u.username);
    if (rejected.length > 0) throw new UnprocessableEntityException({ statusCode: 422, error: 'Unprocessable Entity', message: 'assignee_not_allowed', usernames: rejected });
    return users;
  }

  /** Author and assignees. */
  private async participants(tx: Db, issueId: string): Promise<string[]> {
    const issue = await tx.issue.findUniqueOrThrow({ where: { id: issueId }, select: { authorId: true, assignees: { select: { userId: true } } } });
    // and everyone mentioned in it (ADR-070 §6)
    return [issue.authorId, ...issue.assignees.map((a) => a.userId), ...(await this.mentions.participants(tx, { kind: 'issue', id: issueId }))];
  }

  private async notify(tx: Db, grant: Grant, auth: AuthContext, type: 'issue.assigned' | 'issue.closed' | 'issue.reopened', issue: Issue, recipients: string[]): Promise<void> {
    if (recipients.length === 0) return;
    await this.notifications.issue(tx, {
      type,
      repository: { id: grant.resource.repository.id, label: grant.resource.label },
      issue,
      actor: { id: auth.user.id, username: auth.user.username },
      recipients: await this.access.readers(tx, grant.resource.ctx, recipients),
    });
  }

  private async events(tx: Db, issueId: string, auth: AuthContext, items: (readonly [string, Prisma.InputJsonObject])[]): Promise<void> {
    if (items.length === 0) return;
    await tx.issueEvent.createMany({ data: items.map(([type, metadata]) => ({ issueId, actorId: auth.user.id, type, metadata })) });
  }

  private record(tx: Db, grant: Grant, auth: AuthContext, action: AuditAction, issue: Issue, client: ClientContext, metadata: Record<string, Prisma.InputJsonValue>): Promise<void> {
    const { resource } = grant;
    return this.audit.record(tx, {
      action,
      actor: auditActorOf(auth),
      target: { type: 'issue', id: issue.id },
      namespaceId: resource.namespaceId,
      repositoryId: resource.repository.id,
      client,
      metadata: { repository: resource.label, number: issue.number, ...metadata },
    });
  }
}

const actorOf = (auth: AuthContext) => ({ id: auth.user.id, username: auth.user.username });
