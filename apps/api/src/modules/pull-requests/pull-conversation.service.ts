import { extractMentions } from '@tayyar/shared';
import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { PULL_TIMELINE_LIMIT, type PullComment, type PullEventType, type PullReviewer, type PullTimeline, type PullTimelineItem } from '@tayyar/shared';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import type { ClientContext } from '../../core/http/client-context.js';
import { PrismaService, type Db } from '../../core/prisma/prisma.service.js';
import type { Prisma, PrComment, PullRequest } from '../../generated/prisma/client.js';
import { AuditService } from '../audit/audit.service.js';
import { auditActorOf, type AuthContext } from '../auth/auth.decorators.js';
import { MentionService } from '../mentions/mention.service.js';
import { NotificationWriter } from '../notifications/notification-writer.js';
import { decide } from '../rbac/access-policy.js';
import { AccessService } from '../rbac/access.service.js';
import { assertGranted, type ResourceGrant } from '../rbac/permission.guard.js';
import type { Permission } from '../rbac/permissions.js';
import type { ResolvedRepository } from '../repositories/repository.resolver.js';
import { PullReviewsService } from './pull-reviews.service.js';
import { reviewersOf } from './review-state.js';

type Grant = ResourceGrant<ResolvedRepository>;

const USER_REF = { select: { username: true, displayName: true } } as const;
type CommentWithAuthor = PrComment & { author: { username: string; displayName: string } };

export { reviewersOf };

/**
 * Reviewers, conversation comments and the timeline (ADR-042 §5, §8–11).
 * Every write takes the repository row lock (archived meanwhile = 403) and
 * writes its events and notifications in the same transaction.
 */
@Injectable()
export class PullConversationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationWriter,
    private readonly reviews: PullReviewsService,
    private readonly mentions: MentionService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // --- reviewers (§9) ----------------------------------------------------------

  /**
   * Replaces the reviewer list. Reviewers must be active users who may
   * approve in this repository (DEVELOPER and up, not through an admin
   * override) and not the author. Added reviewers are notified. `required`
   * reviewers must approve before a merge (ADR-043 §8): marking one needs
   * pull_request.create, removing a required reviewer or the mark needs
   * repository.settings (it loosens the merge conditions).
   */
  async setReviewers(grant: Grant, auth: AuthContext, number: number, input: { usernames: string[]; required: string[] }, client: ClientContext): Promise<PullReviewer[]> {
    assertGranted(grant, 'pull_request.create');
    const { usernames } = input;
    const users = await this.prisma.user.findMany({
      where: { username: { in: usernames }, status: 'ACTIVE' },
      select: { id: true, username: true, systemRole: true },
    });
    const missing = usernames.filter((u) => !users.some((x) => x.username === u));
    if (missing.length > 0) throw new UnprocessableEntityException({ statusCode: 422, error: 'Unprocessable Entity', message: 'reviewer_not_found', usernames: missing });
    const notAllowed: string[] = [];
    for (const u of users) {
      const access = await this.access.resolve({ userId: u.id, systemRole: u.systemRole }, grant.resource.ctx);
      if (decide(access, 'review.approve') !== 'allow') notAllowed.push(u.username);
    }
    if (notAllowed.length > 0) throw new UnprocessableEntityException({ statusCode: 422, error: 'Unprocessable Entity', message: 'reviewer_not_allowed', usernames: notAllowed });

    await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, grant.resource.repository.id);
      const pr = await this.findIn(tx, grant, number);
      if (pr.state !== 'OPEN') throw new ConflictException('pull_request_not_open');
      if (users.some((u) => u.id === pr.authorId)) throw new UnprocessableEntityException('reviewer_is_author');
      const current = await tx.pullRequestReviewer.findMany({ where: { pullRequestId: pr.id }, include: { user: { select: { username: true } } } });
      const required = new Set(input.required);
      const added = users.filter((u) => !current.some((c) => c.userId === u.id));
      const removed = current.filter((c) => !users.some((u) => u.id === c.userId));
      const kept = current.filter((c) => users.some((u) => u.id === c.userId));
      const nowRequired = kept.filter((c) => !c.isRequired && required.has(c.user.username));
      const noLongerRequired = kept.filter((c) => c.isRequired && !required.has(c.user.username));
      const loosens = noLongerRequired.length > 0 || removed.some((r) => r.isRequired);
      if (loosens && !this.has(grant, 'repository.settings')) throw new ForbiddenException('required_reviewer_change');
      if (added.length === 0 && removed.length === 0 && nowRequired.length === 0 && noLongerRequired.length === 0) return;
      if (removed.length > 0) await tx.pullRequestReviewer.deleteMany({ where: { pullRequestId: pr.id, userId: { in: removed.map((r) => r.userId) } } });
      if (added.length > 0) {
        await tx.pullRequestReviewer.createMany({
          data: added.map((u) => ({ pullRequestId: pr.id, userId: u.id, requestedById: auth.user.id, isRequired: required.has(u.username) })),
        });
      }
      for (const [rows, isRequired] of [
        [nowRequired, true],
        [noLongerRequired, false],
      ] as const) {
        if (rows.length > 0) await tx.pullRequestReviewer.updateMany({ where: { pullRequestId: pr.id, userId: { in: rows.map((r) => r.userId) } }, data: { isRequired } });
      }
      for (const u of added) await this.event(tx, pr.id, auth, 'review_requested', { reviewer: u.username, required: required.has(u.username) });
      for (const r of removed) await this.event(tx, pr.id, auth, 'review_request_removed', { reviewer: r.user.username });
      await tx.pullRequest.update({ where: { id: pr.id }, data: { updatedAt: this.clock.now() } });
      await this.record(tx, grant, auth, 'pull_request.reviewers_changed', pr, client, {
        added: added.map((u) => u.username),
        removed: removed.map((r) => r.user.username),
        required: [...added.filter((u) => required.has(u.username)).map((u) => u.username), ...nowRequired.map((r) => r.user.username)],
        notRequired: noLongerRequired.map((r) => r.user.username),
      });
      await this.notifications.pullRequest(tx, {
        type: 'pull_request.review_requested',
        repository: { id: grant.resource.repository.id, label: grant.resource.label },
        pullRequest: pr,
        actor: { id: auth.user.id, username: auth.user.username },
        recipients: added.map((u) => u.id),
      });
    });
    return reviewersOf(this.prisma, await this.findIn(this.prisma, grant, number));
  }

  // --- comments (§10) ----------------------------------------------------------

  async addComment(grant: Grant, auth: AuthContext, number: number, body: string): Promise<PullComment> {
    assertGranted(grant, 'comment.create');
    this.mentions.check(body);
    const comment = await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, grant.resource.repository.id);
      const pr = await this.findIn(tx, grant, number);
      const created = await tx.prComment.create({ data: { pullRequestId: pr.id, authorId: auth.user.id, body }, include: { author: USER_REF } });
      await tx.pullRequest.update({ where: { id: pr.id }, data: { updatedAt: this.clock.now() } });
      const actor = { id: auth.user.id, username: auth.user.username };
      // Named in this comment: told "mentioned", not also "commented" (ADR-070 §4).
      const mentioned = await this.mentions.record(tx, grant, { thread: { kind: 'pull_request', ...pr }, source: { kind: 'pr_comment', id: created.id }, actor, text: body });
      // Author, reviewers, everyone mentioned (participants) and everyone who commented before.
      const earlier = await tx.prComment.findMany({ where: { pullRequestId: pr.id }, distinct: ['authorId'], select: { authorId: true } });
      await this.notifications.pullRequest(tx, {
        type: 'pull_request.commented',
        repository: { id: grant.resource.repository.id, label: grant.resource.label },
        pullRequest: pr,
        actor,
        recipients: [...(await this.notifications.participants(tx, pr.id)), ...earlier.map((c) => c.authorId)].filter((id) => !mentioned.includes(id)),
      });
      return created;
    });
    return this.toComment(grant, auth, comment);
  }

  /** Only the author edits, while they may still comment. */
  async editComment(grant: Grant, auth: AuthContext, number: number, id: string, body: string): Promise<PullComment> {
    this.mentions.check(body);
    const comment = await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, grant.resource.repository.id);
      const current = await this.findComment(tx, grant, number, id);
      if (!this.canEdit(grant, auth, current)) throw new ForbiddenException('insufficient_permission');
      const pr = await this.findIn(tx, grant, number);
      const updated = await tx.prComment.update({ where: { id }, data: { body, editedAt: this.clock.now() }, include: { author: USER_REF } });
      // only names new to this comment are told (ADR-070 §3)
      await this.mentions.record(tx, grant, { thread: { kind: 'pull_request', ...pr }, source: { kind: 'pr_comment', id }, actor: { id: auth.user.id, username: auth.user.username }, text: body });
      return updated;
    });
    return this.toComment(grant, auth, comment);
  }

  /** Soft delete ("Bu yorum silindi"): the author, or repository.settings. The text is gone. */
  async deleteComment(grant: Grant, auth: AuthContext, number: number, id: string, client: ClientContext): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, grant.resource.repository.id);
      const current = await this.findComment(tx, grant, number, id);
      if (!this.canDelete(grant, auth, current)) throw new ForbiddenException('insufficient_permission');
      await tx.prComment.update({ where: { id }, data: { body: '', deletedAt: this.clock.now() } });
      const pr = await this.findIn(tx, grant, number);
      await this.record(tx, grant, auth, 'pull_request.comment_deleted', pr, client, { comment: id, own: current.authorId === auth.user.id });
    });
  }

  // --- timeline (§5) -----------------------------------------------------------

  /** Events, comments and reviews, oldest first; at most the newest PULL_TIMELINE_LIMIT. */
  async timeline(grant: Grant, auth: AuthContext, number: number): Promise<PullTimeline> {
    const pr = await this.findIn(this.prisma, grant, number);
    const take = PULL_TIMELINE_LIMIT + 1;
    const [events, comments] = await Promise.all([
      this.prisma.pullRequestEvent.findMany({ where: { pullRequestId: pr.id }, include: { actor: USER_REF }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take }),
      this.prisma.prComment.findMany({ where: { pullRequestId: pr.id }, include: { author: USER_REF }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take }),
    ]);
    const items: (PullTimelineItem & { at: number })[] = [
      ...events.map((e) => ({
        kind: 'event' as const,
        id: e.id,
        type: e.type as PullEventType,
        actor: e.actor,
        metadata: e.metadata as Record<string, unknown>,
        createdAt: e.createdAt.toISOString(),
        at: e.createdAt.getTime(),
      })),
      ...comments.map((c) => ({ kind: 'comment' as const, ...this.toComment(grant, auth, c), at: c.createdAt.getTime() })),
      ...(await this.reviews.timelineItems(grant, auth, pr)),
    ];
    // ids are UUIDv7: time-ordered, a stable tie-break within one millisecond
    items.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
    const kept = items.slice(-PULL_TIMELINE_LIMIT);
    return { items: kept.map(({ at: _at, ...item }) => item), truncated: items.length > PULL_TIMELINE_LIMIT };
  }

  // --- rules -------------------------------------------------------------------

  private has(grant: Grant, permission: Permission): boolean {
    return decide(grant.access, permission) === 'allow';
  }

  private canEdit(grant: Grant, auth: AuthContext, c: PrComment): boolean {
    return !grant.resource.repository.isArchived && c.deletedAt === null && c.authorId === auth.user.id && this.has(grant, 'comment.create');
  }

  private canDelete(grant: Grant, auth: AuthContext, c: PrComment): boolean {
    if (grant.resource.repository.isArchived || c.deletedAt !== null) return false;
    return (c.authorId === auth.user.id && this.has(grant, 'comment.create')) || this.has(grant, 'repository.settings');
  }

  private toComment(grant: Grant, auth: AuthContext, c: CommentWithAuthor): PullComment {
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

  // --- helpers -----------------------------------------------------------------

  private async findIn(db: Db, grant: Grant, number: number): Promise<PullRequest> {
    const pr = await db.pullRequest.findUnique({ where: { repositoryId_number: { repositoryId: grant.resource.repository.id, number } } });
    if (!pr) throw new NotFoundException('pull_request_not_found');
    return pr;
  }

  private async findComment(tx: Db, grant: Grant, number: number, id: string): Promise<PrComment> {
    const comment = await tx.prComment.findFirst({ where: { id, pullRequest: { repositoryId: grant.resource.repository.id, number } } });
    if (!comment) throw new NotFoundException('comment_not_found');
    if (comment.deletedAt) throw new ConflictException('comment_deleted');
    return comment;
  }

  private async lock(tx: Db, repositoryId: string): Promise<void> {
    const [row] = await tx.$queryRaw<{ is_archived: boolean }[]>`
      SELECT is_archived FROM repositories WHERE id = ${repositoryId}::uuid AND deleted_at IS NULL FOR UPDATE`;
    if (!row) throw new NotFoundException('not_found');
    if (row.is_archived) throw new ForbiddenException('repository_archived');
  }

  private event(tx: Db, pullRequestId: string, auth: AuthContext, type: PullEventType, metadata: Prisma.InputJsonObject): Promise<unknown> {
    return tx.pullRequestEvent.create({ data: { pullRequestId, actorId: auth.user.id, type, metadata } });
  }

  private record(
    tx: Db,
    grant: Grant,
    auth: AuthContext,
    action: 'pull_request.reviewers_changed' | 'pull_request.comment_deleted',
    pr: PullRequest,
    client: ClientContext,
    metadata: Record<string, Prisma.InputJsonValue>,
  ): Promise<void> {
    const { resource } = grant;
    return this.audit.record(tx, {
      action,
      actor: auditActorOf(auth),
      target: { type: 'pull_request', id: pr.id },
      namespaceId: resource.namespaceId,
      repositoryId: resource.repository.id,
      client,
      metadata: { repository: resource.label, number: pr.number, ...metadata },
    });
  }
}
