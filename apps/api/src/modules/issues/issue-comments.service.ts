import { extractMentions } from '@tayyar/shared';
import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { ISSUE_TIMELINE_LIMIT, type IssueComment, type IssueEventType, type IssueTimeline, type IssueTimelineItem } from '@tayyar/shared';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import type { ClientContext } from '../../core/http/client-context.js';
import { PrismaService, type Db } from '../../core/prisma/prisma.service.js';
import type { IssueComment as IssueCommentRow } from '../../generated/prisma/client.js';
import { AuditService } from '../audit/audit.service.js';
import { auditActorOf, type AuthContext } from '../auth/auth.decorators.js';
import { IssueAccess } from '../issue-links/issue-access.js';
import { MentionService } from '../mentions/mention.service.js';
import { NotificationWriter } from '../notifications/notification-writer.js';
import { assertGranted } from '../rbac/permission.guard.js';
import { assertIssueRate, findIssue, has, lockRepository, USER_REF, type Grant } from './issue-support.js';

type CommentWithAuthor = IssueCommentRow & { author: { username: string; displayName: string } };

/**
 * Issue conversation and timeline (ADR-058 §3, §7, §9): the rules of pull
 * request comments (ADR-042 §8, §10). Deleting is soft; deleting someone
 * else's comment (repository.settings) is audited.
 */
@Injectable()
export class IssueCommentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationWriter,
    private readonly access: IssueAccess,
    private readonly mentions: MentionService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async add(grant: Grant, auth: AuthContext, number: number, body: string): Promise<IssueComment> {
    assertGranted(grant, 'comment.create');
    this.mentions.check(body);
    const comment = await this.prisma.$transaction(async (tx) => {
      await lockRepository(tx, grant.resource.repository.id);
      await assertIssueRate(tx, auth.user.id);
      const issue = await findIssue(tx, grant, number);
      const created = await tx.issueComment.create({ data: { issueId: issue.id, authorId: auth.user.id, body }, include: { author: USER_REF } });
      await tx.issue.update({ where: { id: issue.id }, data: { commentCount: { increment: 1 }, updatedAt: this.clock.now() } });
      const actor = { id: auth.user.id, username: auth.user.username };
      // Named in this comment: told "mentioned", not also "commented" (ADR-070 §4).
      const mentioned = await this.mentions.record(tx, grant, { thread: { kind: 'issue', ...issue }, source: { kind: 'issue_comment', id: created.id }, actor, text: body });
      // Author, assignees, everyone who commented before (ADR-058 §9) and everyone mentioned before (ADR-070 §6).
      const [earlier, assignees, followers] = await Promise.all([
        tx.issueComment.findMany({ where: { issueId: issue.id, deletedAt: null }, distinct: ['authorId'], select: { authorId: true } }),
        tx.issueAssignee.findMany({ where: { issueId: issue.id }, select: { userId: true } }),
        this.mentions.participants(tx, { kind: 'issue', id: issue.id }),
      ]);
      const readers = await this.access.readers(tx, grant.resource.ctx, [issue.authorId, ...assignees.map((a) => a.userId), ...earlier.map((c) => c.authorId), ...followers]);
      await this.notifications.issue(tx, {
        type: 'issue.commented',
        repository: { id: grant.resource.repository.id, label: grant.resource.label },
        issue,
        actor,
        recipients: readers.filter((id) => !mentioned.includes(id)),
      });
      return created;
    });
    return this.toComment(grant, auth, comment);
  }

  /** Only the author edits, while they may still comment. */
  async edit(grant: Grant, auth: AuthContext, number: number, id: string, body: string): Promise<IssueComment> {
    this.mentions.check(body);
    const comment = await this.prisma.$transaction(async (tx) => {
      await lockRepository(tx, grant.resource.repository.id);
      const current = await this.find(tx, grant, number, id);
      if (!this.canEdit(grant, auth, current)) throw new ForbiddenException('insufficient_permission');
      const issue = await findIssue(tx, grant, number);
      const updated = await tx.issueComment.update({ where: { id }, data: { body, editedAt: this.clock.now() }, include: { author: USER_REF } });
      // only names new to this comment are told (ADR-070 §3)
      await this.mentions.record(tx, grant, { thread: { kind: 'issue', ...issue }, source: { kind: 'issue_comment', id }, actor: { id: auth.user.id, username: auth.user.username }, text: body });
      return updated;
    });
    return this.toComment(grant, auth, comment);
  }

  /** Soft delete: the author, or repository.settings. The text is gone; someone else's comment is audited. */
  async delete(grant: Grant, auth: AuthContext, number: number, id: string, client: ClientContext): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await lockRepository(tx, grant.resource.repository.id);
      const current = await this.find(tx, grant, number, id);
      if (!this.canDelete(grant, auth, current)) throw new ForbiddenException('insufficient_permission');
      await tx.issueComment.update({ where: { id }, data: { body: '', deletedAt: this.clock.now() } });
      const issue = await tx.issue.update({ where: { id: current.issueId }, data: { commentCount: { decrement: 1 } } });
      if (current.authorId === auth.user.id) return;
      const { resource } = grant;
      await this.audit.record(tx, {
        action: 'issue.comment_deleted',
        actor: auditActorOf(auth),
        target: { type: 'issue', id: issue.id },
        namespaceId: resource.namespaceId,
        repositoryId: resource.repository.id,
        client,
        metadata: { repository: resource.label, number: issue.number, comment: id },
      });
    });
  }

  /** Events and comments, oldest first; at most the newest ISSUE_TIMELINE_LIMIT. */
  async timeline(grant: Grant, auth: AuthContext, number: number): Promise<IssueTimeline> {
    const issue = await findIssue(this.prisma, grant, number);
    const take = ISSUE_TIMELINE_LIMIT + 1;
    const [events, comments] = await Promise.all([
      this.prisma.issueEvent.findMany({ where: { issueId: issue.id }, include: { actor: USER_REF }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take }),
      this.prisma.issueComment.findMany({ where: { issueId: issue.id }, include: { author: USER_REF }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take }),
    ]);
    const items: (IssueTimelineItem & { at: number })[] = [
      ...events.map((e) => ({
        kind: 'event' as const,
        id: e.id,
        type: e.type as IssueEventType,
        actor: e.actor,
        metadata: e.metadata as Record<string, unknown>,
        createdAt: e.createdAt.toISOString(),
        at: e.createdAt.getTime(),
      })),
      ...comments.map((c) => ({ kind: 'comment' as const, ...this.toComment(grant, auth, c), at: c.createdAt.getTime() })),
    ];
    // ids are UUIDv7: time-ordered, a stable tie-break within one millisecond
    items.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
    const kept = items.slice(-ISSUE_TIMELINE_LIMIT);
    return { items: kept.map(({ at: _at, ...item }) => item), truncated: items.length > ISSUE_TIMELINE_LIMIT };
  }

  private canEdit(grant: Grant, auth: AuthContext, c: IssueCommentRow): boolean {
    return !grant.resource.repository.isArchived && c.deletedAt === null && c.authorId === auth.user.id && has(grant, 'comment.create');
  }

  private canDelete(grant: Grant, auth: AuthContext, c: IssueCommentRow): boolean {
    if (grant.resource.repository.isArchived || c.deletedAt !== null) return false;
    return (c.authorId === auth.user.id && has(grant, 'comment.create')) || has(grant, 'repository.settings');
  }

  private toComment(grant: Grant, auth: AuthContext, c: CommentWithAuthor): IssueComment {
    return {
      id: c.id,
      author: c.author,
      body: c.deletedAt ? '' : c.body,
      mentions: c.deletedAt ? [] : extractMentions(c.body),
      deleted: c.deletedAt !== null,
      createdAt: c.createdAt.toISOString(),
      editedAt: c.editedAt?.toISOString() ?? null,
      viewer: { canEdit: this.canEdit(grant, auth, c), canDelete: this.canDelete(grant, auth, c) },
    };
  }

  private async find(tx: Db, grant: Grant, number: number, id: string): Promise<IssueCommentRow> {
    const comment = await tx.issueComment.findFirst({ where: { id, issue: { repositoryId: grant.resource.repository.id, number } } });
    if (!comment) throw new NotFoundException('comment_not_found');
    if (comment.deletedAt) throw new ConflictException('comment_deleted');
    return comment;
  }
}
