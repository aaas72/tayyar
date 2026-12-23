import { extractMentions, extractSuggestion } from '@tayyar/shared';
import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import {
  PULL_TIMELINE_LIMIT,
  REVIEW_COMMENTS_PER_PULL_MAX,
  SubmitReviewSchema,
  type DiffSide,
  type NotificationType,
  type PullLineComment,
  type PullReview,
  type PullThread,
  type PullTimelineItem,
} from '@tayyar/shared';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import type { ClientContext } from '../../core/http/client-context.js';
import { PrismaService, type Db } from '../../core/prisma/prisma.service.js';
import type { Prisma, PullRequest, Review, ReviewComment } from '../../generated/prisma/client.js';
import { AuditService } from '../audit/audit.service.js';
import { auditActorOf, type AuthContext } from '../auth/auth.decorators.js';
import { GitReader } from '../git/git-reader.js';
import { RepositoryStorageMissingError } from '../git/git.errors.js';
import { RepoStorage } from '../git/repo-storage.js';
import { MentionService } from '../mentions/mention.service.js';
import { NotificationWriter } from '../notifications/notification-writer.js';
import { decide } from '../rbac/access-policy.js';
import { assertGranted, type ResourceGrant } from '../rbac/permission.guard.js';
import type { Permission } from '../rbac/permissions.js';
import type { ResolvedRepository } from '../repositories/repository.resolver.js';
import { findDiffLine, hunkSnippet, mapRange, parseRanges } from './review-position.js';
import { REVIEW_STATE, verdictsOf } from './review-state.js';

type Grant = ResourceGrant<ResolvedRepository>;
type SubmitReviewInput = z.infer<typeof SubmitReviewSchema>;

const USER_REF = { select: { username: true, displayName: true } } as const;
type UserRef = { username: string; displayName: string };
type LineCommentRow = ReviewComment & { author: UserRef; resolvedBy: UserRef | null; suggestionAppliedBy: UserRef | null };
const LINE_COMMENT_INCLUDE = { author: USER_REF, resolvedBy: USER_REF, suggestionAppliedBy: USER_REF } as const;
/** What a line comment's suggestion state depends on, from its thread (ADR-072 §2–7). */
type SuggestionContext = { side: DiffSide; outdated: boolean; open: boolean };
type ReviewRow = Review & { reviewer: UserRef; dismissedBy: UserRef | null };

const ACTION_STATE = { approve: 'APPROVED', request_changes: 'CHANGES_REQUESTED', comment: 'COMMENTED' } as const;
const ACTION_NOTIFICATION: Record<SubmitReviewInput['action'], NotificationType> = {
  approve: 'pull_request.approved',
  request_changes: 'pull_request.changes_requested',
  comment: 'pull_request.reviewed',
};
const SIDE = { old: 'OLD', new: 'NEW' } as const;
/** Distinct (side, commits, path) diffs computed per request at most (ADR-043 §14); the rest are outdated. */
const POSITION_DIFFS_MAX = 50;

/** Where the pull request's diff is now: head and merge base (same as the files tab). */
interface DiffBase {
  head: string;
  base: string;
}

/**
 * Reviews and line comments (ADR-043 §6-14). Writes take the repository
 * row lock, like every pull request write, and write audit and
 * notifications in the same transaction. Positions of line comments are
 * computed on read.
 */
@Injectable()
export class PullReviewsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reader: GitReader,
    private readonly storage: RepoStorage,
    private readonly audit: AuditService,
    private readonly notifications: NotificationWriter,
    private readonly mentions: MentionService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // --- reviews (§6) ------------------------------------------------------------

  /**
   * Approve and request changes need review.approve and are not for the
   * author; a comment review needs comment.create. Line comments must point
   * at a line of the diff as it is now; the head must be the one the
   * reviewer saw.
   */
  async submit(grant: Grant, auth: AuthContext, number: number, input: SubmitReviewInput, client: ClientContext): Promise<PullReview> {
    assertGranted(grant, input.action === 'comment' ? 'comment.create' : 'review.approve');
    const gitDir = await this.gitDir(grant);
    const before = await this.findIn(this.prisma, grant, number);
    if (input.action !== 'comment' && before.authorId === auth.user.id) throw new ForbiddenException('cannot_review_own');
    if (before.headSha !== input.expectedHeadOid) throw new ConflictException('head_changed');
    // each text on its own: the review and every line comment (ADR-070 §5)
    for (const text of [input.body, ...input.comments.map((c) => c.body)]) this.mentions.check(text);

    // Anchor the line comments on the diff of the head the reviewer saw (git work, outside the lock).
    let anchored: Array<SubmitReviewInput['comments'][number] & { baseSha: string; diffHunk: string }> = [];
    if (input.comments.length > 0) {
      const { base } = await this.diffBase(gitDir, before);
      const diff = await this.reader.diff(gitDir, base, before.headSha);
      anchored = input.comments.map((c, index) => {
        const fail = (message: string) => new UnprocessableEntityException({ statusCode: 422, error: 'Unprocessable Entity', message, index });
        const found = findDiffLine(diff, c.path, c.side, c.line);
        if (!found) throw fail('line_not_in_diff');
        // a range: both ends on the same side of one hunk (ADR-072 §1)
        const start = c.startLine === undefined ? found : findDiffLine(diff, c.path, c.side, c.startLine);
        if (!start || start.hunk !== found.hunk) throw fail('line_range_not_in_diff');
        const diffHunk = hunkSnippet(found.hunk, found.index, start.index);
        if (diffHunk === null) throw fail('line_range_too_long');
        return { ...c, baseSha: base, diffHunk };
      });
    }

    const review = await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, grant.resource.repository.id);
      const pr = await this.findIn(tx, grant, number);
      if (pr.state !== 'OPEN') throw new ConflictException('pull_request_not_open');
      if (pr.headSha !== input.expectedHeadOid) throw new ConflictException('head_changed');
      await this.assertRoom(tx, pr.id, anchored.length);
      const created = await tx.review.create({
        data: { pullRequestId: pr.id, reviewerId: auth.user.id, state: ACTION_STATE[input.action], commitSha: pr.headSha, body: input.body.trim() ? input.body : '' },
        include: { reviewer: USER_REF, dismissedBy: USER_REF },
      });
      let lineComments: Array<{ id: string; body: string }> = [];
      if (anchored.length > 0) {
        lineComments = await tx.reviewComment.createManyAndReturn({
          select: { id: true, body: true },
          data: anchored.map((c) => ({
            reviewId: created.id,
            pullRequestId: pr.id,
            authorId: auth.user.id,
            path: c.path,
            side: SIDE[c.side],
            startLine: c.startLine ?? null,
            line: c.line,
            commitSha: pr.headSha,
            baseSha: c.baseSha,
            diffHunk: c.diffHunk,
            body: c.body,
          })),
        });
      }
      await tx.pullRequest.update({ where: { id: pr.id }, data: { updatedAt: this.clock.now() } });
      // The text is user content: the audit record names the verdict and how many line comments.
      await this.record(tx, grant, auth, 'pull_request.reviewed', pr, client, { review: created.id, state: REVIEW_STATE[created.state], comments: anchored.length });
      const actor = { id: auth.user.id, username: auth.user.username };
      // Named in the review or a line comment: told "mentioned", not also about the review (ADR-070 §4).
      const mentioned = new Set(await this.mentions.record(tx, grant, { thread: { kind: 'pull_request', ...pr }, source: { kind: 'review', id: created.id }, actor, text: created.body }));
      for (const c of lineComments) {
        for (const id of await this.mentions.record(tx, grant, { thread: { kind: 'pull_request', ...pr }, source: { kind: 'review_comment', id: c.id }, actor, text: c.body })) mentioned.add(id);
      }
      await this.notifications.pullRequest(tx, {
        type: ACTION_NOTIFICATION[input.action],
        repository: { id: grant.resource.repository.id, label: grant.resource.label },
        pullRequest: pr,
        actor,
        recipients: (await this.notifications.participants(tx, pr.id)).filter((id) => !mentioned.has(id)),
      });
      return created;
    });
    return this.toReview(grant, await this.findIn(this.prisma, grant, number), review, await verdictsOf(this.prisma, review.pullRequestId));
  }

  /**
   * repository.settings dismisses a reviewer's standing approval or change
   * request, with a reason (ADR-043 §7). Older, superseded reviews cannot be
   * dismissed: they no longer count.
   */
  async dismiss(grant: Grant, auth: AuthContext, number: number, reviewId: string, reason: string, client: ClientContext): Promise<PullReview> {
    assertGranted(grant, 'repository.settings');
    const review = await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, grant.resource.repository.id);
      const pr = await this.findIn(tx, grant, number);
      const target = await tx.review.findFirst({ where: { id: reviewId, pullRequestId: pr.id }, include: { reviewer: USER_REF } });
      if (!target) throw new NotFoundException('review_not_found');
      if (pr.state !== 'OPEN') throw new ConflictException('pull_request_not_open');
      const current = (await verdictsOf(tx, pr.id)).get(target.reviewerId);
      if (current?.reviewId !== target.id) throw new ConflictException('review_not_dismissable');
      const now = this.clock.now();
      const updated = await tx.review.update({
        where: { id: target.id },
        data: { state: 'DISMISSED', dismissedAt: now, dismissedById: auth.user.id, dismissReason: reason },
        include: { reviewer: USER_REF, dismissedBy: USER_REF },
      });
      const state = REVIEW_STATE[target.state];
      await tx.pullRequestEvent.create({ data: { pullRequestId: pr.id, actorId: auth.user.id, type: 'review_dismissed', metadata: { reviewer: target.reviewer.username, state, reason } } });
      await tx.pullRequest.update({ where: { id: pr.id }, data: { updatedAt: now } });
      await this.record(tx, grant, auth, 'pull_request.review_dismissed', pr, client, { review: target.id, reviewer: target.reviewer.username, state, reason });
      return updated;
    });
    return this.toReview(grant, await this.findIn(this.prisma, grant, number), review, await verdictsOf(this.prisma, review.pullRequestId));
  }

  // --- threads (§10-11) --------------------------------------------------------

  async threads(grant: Grant, auth: AuthContext, number: number): Promise<PullThread[]> {
    const pr = await this.findIn(this.prisma, grant, number);
    return this.buildThreads(grant, auth, pr, await this.loadComments(this.prisma, pr.id));
  }

  /** A reply is its own comment review on the thread's anchor; allowed on closed pull requests too. */
  async reply(grant: Grant, auth: AuthContext, number: number, rootId: string, body: string): Promise<PullThread> {
    assertGranted(grant, 'comment.create');
    this.mentions.check(body);
    const pr = await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, grant.resource.repository.id);
      const pr = await this.findIn(tx, grant, number);
      const root = await this.findRoot(tx, pr.id, rootId);
      if (root.deletedAt) throw new ConflictException('comment_deleted');
      await this.assertRoom(tx, pr.id, 1);
      const review = await tx.review.create({ data: { pullRequestId: pr.id, reviewerId: auth.user.id, state: 'COMMENTED', commitSha: pr.headSha } });
      const replyRow = await tx.reviewComment.create({
        data: {
          reviewId: review.id,
          pullRequestId: pr.id,
          authorId: auth.user.id,
          inReplyToId: root.id,
          path: root.path,
          side: root.side,
          line: root.line,
          commitSha: root.commitSha,
          baseSha: root.baseSha,
          diffHunk: root.diffHunk,
          body,
        },
      });
      await tx.pullRequest.update({ where: { id: pr.id }, data: { updatedAt: this.clock.now() } });
      const actor = { id: auth.user.id, username: auth.user.username };
      const mentioned = await this.mentions.record(tx, grant, { thread: { kind: 'pull_request', ...pr }, source: { kind: 'review_comment', id: replyRow.id }, actor, text: body });
      const thread = await tx.reviewComment.findMany({ where: { OR: [{ id: root.id }, { inReplyToId: root.id }] }, distinct: ['authorId'], select: { authorId: true } });
      await this.notifications.pullRequest(tx, {
        type: 'pull_request.commented',
        repository: { id: grant.resource.repository.id, label: grant.resource.label },
        pullRequest: pr,
        actor,
        recipients: [...(await this.notifications.participants(tx, pr.id)), ...thread.map((c) => c.authorId)].filter((id) => !mentioned.includes(id)),
      });
      return pr;
    });
    return this.thread(grant, auth, pr, rootId);
  }

  /** The pull request author, the thread's author or anyone who may open pull requests. */
  async resolve(grant: Grant, auth: AuthContext, number: number, rootId: string, resolved: boolean): Promise<PullThread> {
    const pr = await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, grant.resource.repository.id);
      const pr = await this.findIn(tx, grant, number);
      const root = await this.findRoot(tx, pr.id, rootId);
      if (!this.canResolve(grant, auth, pr, root)) throw new ForbiddenException('insufficient_permission');
      if ((root.resolvedAt !== null) !== resolved) {
        await tx.reviewComment.update({
          where: { id: root.id },
          data: resolved ? { resolvedAt: this.clock.now(), resolvedById: auth.user.id } : { resolvedAt: null, resolvedById: null },
        });
      }
      return pr;
    });
    return this.thread(grant, auth, pr, rootId);
  }

  async editLineComment(grant: Grant, auth: AuthContext, number: number, id: string, body: string): Promise<PullLineComment> {
    this.mentions.check(body);
    const comment = await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, grant.resource.repository.id);
      const current = await this.findComment(tx, grant, number, id);
      if (!this.canEdit(grant, auth, current)) throw new ForbiddenException('insufficient_permission');
      const pr = await this.findIn(tx, grant, number);
      const updated = await tx.reviewComment.update({ where: { id }, data: { body, editedAt: this.clock.now() }, include: LINE_COMMENT_INCLUDE });
      // only names new to this comment are told (ADR-070 §3)
      await this.mentions.record(tx, grant, { thread: { kind: 'pull_request', ...pr }, source: { kind: 'review_comment', id }, actor: { id: auth.user.id, username: auth.user.username }, text: body });
      return { updated, pr };
    });
    // the suggestion state depends on the thread (ADR-072 §2–7)
    const thread = await this.thread(grant, auth, comment.pr, comment.updated.inReplyToId ?? comment.updated.id);
    return thread.comments.find((c) => c.id === id)!;
  }

  /** Soft delete: the author, or repository.settings; the thread stays. */
  async deleteLineComment(grant: Grant, auth: AuthContext, number: number, id: string, client: ClientContext): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, grant.resource.repository.id);
      const current = await this.findComment(tx, grant, number, id);
      if (!this.canDelete(grant, auth, current)) throw new ForbiddenException('insufficient_permission');
      await tx.reviewComment.update({ where: { id }, data: { body: '', deletedAt: this.clock.now() } });
      const pr = await this.findIn(tx, grant, number);
      await this.record(tx, grant, auth, 'pull_request.review_comment_deleted', pr, client, { comment: id, own: current.authorId === auth.user.id });
    });
  }

  // --- timeline ----------------------------------------------------------------

  /**
   * Review items with the threads they started (newest PULL_TIMELINE_LIMIT
   * + 1 reviews, so the caller can tell truncation). A review with no text
   * and no threads of its own (only replies) is not an item.
   */
  async timelineItems(grant: Grant, auth: AuthContext, pr: PullRequest): Promise<Array<PullTimelineItem & { at: number }>> {
    const [reviews, comments, verdicts] = await Promise.all([
      this.prisma.review.findMany({
        where: { pullRequestId: pr.id },
        include: { reviewer: USER_REF, dismissedBy: USER_REF },
        orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }],
        take: PULL_TIMELINE_LIMIT + 1,
      }),
      this.loadComments(this.prisma, pr.id),
      verdictsOf(this.prisma, pr.id),
    ]);
    if (reviews.length === 0) return [];
    const threads = await this.buildThreads(grant, auth, pr, comments);
    const byReview = new Map<string, PullThread[]>();
    for (const t of threads) byReview.set(t.reviewId, [...(byReview.get(t.reviewId) ?? []), t]);
    return reviews
      .filter((r) => r.state !== 'COMMENTED' || r.body !== '' || byReview.has(r.id))
      .map((r) => ({ kind: 'review' as const, ...this.toReview(grant, pr, r, verdicts), threads: byReview.get(r.id) ?? [], at: r.submittedAt.getTime() }));
  }

  // --- positions ---------------------------------------------------------------

  private async buildThreads(grant: Grant, auth: AuthContext, pr: PullRequest, rows: LineCommentRow[]): Promise<PullThread[]> {
    const roots = rows.filter((c) => c.inReplyToId === null);
    if (roots.length === 0) return [];
    const replies = new Map<string, LineCommentRow[]>();
    for (const c of rows) if (c.inReplyToId) replies.set(c.inReplyToId, [...(replies.get(c.inReplyToId) ?? []), c]);
    const now = await this.currentDiffBase(grant, pr);
    const positions = await this.positions(grant, roots, now);
    return roots.map((root) => {
      const at = positions.get(root.id) ?? null;
      const side: DiffSide = root.side === 'OLD' ? 'old' : 'new';
      const context: SuggestionContext = { side, outdated: at === null, open: pr.state === 'OPEN' };
      return {
        id: root.id,
        reviewId: root.reviewId,
        path: root.path,
        side,
        originalStartLine: root.startLine,
        originalLine: root.line,
        startLine: at && root.startLine !== null ? at.start : null,
        line: at?.end ?? null,
        outdated: at === null,
        commitOid: root.commitSha,
        diffHunk: root.diffHunk,
        resolved: root.resolvedAt !== null,
        resolvedBy: root.resolvedBy,
        comments: [root, ...(replies.get(root.id) ?? [])].map((c) => this.toLineComment(grant, auth, c, context)),
        viewer: {
          canReply: !grant.resource.repository.isArchived && root.deletedAt === null && this.has(grant, 'comment.create'),
          canResolve: this.canResolve(grant, auth, pr, root),
        },
      };
    });
  }

  /**
   * Current line of each root comment (ADR-043 §11), null = outdated. New
   * side: from the commented head to the current head; old side: from the
   * merge base it was written against to the current one. At most
   * POSITION_DIFFS_MAX diffs; a commit that is gone makes the thread outdated.
   */
  private async positions(grant: Grant, roots: LineCommentRow[], now: DiffBase | null): Promise<Map<string, { start: number; end: number } | null>> {
    const out = new Map<string, { start: number; end: number } | null>();
    const cache = new Map<string, ReturnType<typeof parseRanges> | null>();
    const gitDir = this.storage.pathFor(grant.resource.repository.id);
    for (const root of roots) {
      if (!now) {
        out.set(root.id, null);
        continue;
      }
      const [from, to] = root.side === 'NEW' ? [root.commitSha, now.head] : [root.baseSha, now.base];
      const start = root.startLine ?? root.line;
      if (from === to) {
        out.set(root.id, { start, end: root.line });
        continue;
      }
      const key = `${from}:${to}:${root.path}`;
      if (!cache.has(key)) {
        if (cache.size >= POSITION_DIFFS_MAX) {
          out.set(root.id, null);
          continue;
        }
        try {
          const changes = await this.reader.fileChanges(gitDir, from, to, root.path);
          cache.set(key, changes.gone ? null : parseRanges(changes.patch));
        } catch {
          cache.set(key, null);
        }
      }
      const ranges = cache.get(key);
      // every line of a range must be unchanged and still together (ADR-072 §4)
      out.set(root.id, ranges ? mapRange(start, root.line, ranges) : null);
    }
    return out;
  }

  /** Head and merge base of the diff as the files tab shows it now; null when the storage is missing. */
  private async currentDiffBase(grant: Grant, pr: PullRequest): Promise<DiffBase | null> {
    if (!(await this.storage.exists(grant.resource.repository.id))) return null;
    return this.diffBase(this.storage.pathFor(grant.resource.repository.id), pr);
  }

  /** Same rule as the files tab: open = merge base with the target as it is now, otherwise the recorded base. */
  private async diffBase(gitDir: string, pr: PullRequest): Promise<DiffBase> {
    if (pr.state !== 'OPEN') return { head: pr.headSha, base: pr.baseSha };
    const target = await this.reader.branchOid(gitDir, pr.targetBranch);
    const base = (target && (await this.reader.mergeBase(gitDir, target, pr.headSha))) ?? pr.baseSha;
    return { head: pr.headSha, base };
  }

  // --- rules -------------------------------------------------------------------

  private has(grant: Grant, permission: Permission): boolean {
    return decide(grant.access, permission) === 'allow';
  }

  private canEdit(grant: Grant, auth: AuthContext, c: ReviewComment): boolean {
    return !grant.resource.repository.isArchived && c.deletedAt === null && c.authorId === auth.user.id && this.has(grant, 'comment.create');
  }

  private canDelete(grant: Grant, auth: AuthContext, c: ReviewComment): boolean {
    if (grant.resource.repository.isArchived || c.deletedAt !== null) return false;
    return (c.authorId === auth.user.id && this.has(grant, 'comment.create')) || this.has(grant, 'repository.settings');
  }

  private canResolve(grant: Grant, auth: AuthContext, pr: PullRequest, root: ReviewComment): boolean {
    if (grant.resource.repository.isArchived) return false;
    if (this.has(grant, 'pull_request.create')) return true;
    return (pr.authorId === auth.user.id || root.authorId === auth.user.id) && this.has(grant, 'comment.create');
  }

  private toReview(grant: Grant, pr: PullRequest, r: ReviewRow, verdicts: Awaited<ReturnType<typeof verdictsOf>>): PullReview {
    const standing = verdicts.get(r.reviewerId)?.reviewId === r.id;
    return {
      id: r.id,
      reviewer: r.reviewer,
      state: REVIEW_STATE[r.state],
      body: r.body,
      mentions: extractMentions(r.body),
      commitOid: r.commitSha,
      submittedAt: r.submittedAt.toISOString(),
      dismissal: r.dismissedAt ? { by: r.dismissedBy, reason: r.dismissReason ?? '', at: r.dismissedAt.toISOString() } : null,
      viewer: { canDismiss: standing && pr.state === 'OPEN' && !grant.resource.repository.isArchived && this.has(grant, 'repository.settings') },
    };
  }

  private toLineComment(grant: Grant, auth: AuthContext, c: LineCommentRow, context: SuggestionContext): PullLineComment {
    return {
      id: c.id,
      author: c.author,
      body: c.deletedAt ? '' : c.body,
      mentions: c.deletedAt ? [] : extractMentions(c.body),
      deleted: c.deletedAt !== null,
      createdAt: c.createdAt.toISOString(),
      editedAt: c.editedAt?.toISOString() ?? null,
      suggestion: c.deletedAt ? null : this.suggestionOf(grant, c, context),
      viewer: { canEdit: this.canEdit(grant, auth, c), canDelete: this.canDelete(grant, auth, c) },
    };
  }

  /** ADR-072 §2–7: whether the comment holds a suggestion and whether it can be applied now. */
  private suggestionOf(grant: Grant, c: LineCommentRow, context: SuggestionContext): PullLineComment['suggestion'] {
    const found = extractSuggestion(c.body);
    if (found.kind === 'none' && c.suggestionAppliedCommitSha === null) return null;
    const applied =
      c.suggestionAppliedCommitSha !== null && c.suggestionAppliedAt !== null
        ? { commit: c.suggestionAppliedCommitSha, by: c.suggestionAppliedBy, at: c.suggestionAppliedAt.toISOString() }
        : null;
    const state = applied
      ? 'applied'
      : found.kind === 'many'
        ? 'many'
        : context.side === 'old'
          ? 'old_side'
          : !context.open
            ? 'closed'
            : context.outdated
              ? 'outdated'
              : 'open';
    const canApply = state === 'open' && !grant.resource.repository.isArchived && this.has(grant, 'repository.push');
    return { state, applied, viewer: { canApply } };
  }

  // --- helpers -----------------------------------------------------------------

  private async thread(grant: Grant, auth: AuthContext, pr: PullRequest, rootId: string): Promise<PullThread> {
    const fresh = await this.findIn(this.prisma, grant, pr.number);
    const thread = (await this.buildThreads(grant, auth, fresh, await this.loadComments(this.prisma, fresh.id))).find((t) => t.id === rootId);
    if (!thread) throw new NotFoundException('thread_not_found');
    return thread;
  }

  private loadComments(db: Db, pullRequestId: string): Promise<LineCommentRow[]> {
    return db.reviewComment.findMany({
      where: { pullRequestId },
      include: LINE_COMMENT_INCLUDE,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: REVIEW_COMMENTS_PER_PULL_MAX,
    });
  }

  private async assertRoom(tx: Db, pullRequestId: string, adding: number): Promise<void> {
    if (adding === 0) return;
    const count = await tx.reviewComment.count({ where: { pullRequestId } });
    if (count + adding > REVIEW_COMMENTS_PER_PULL_MAX) throw new UnprocessableEntityException('too_many_comments');
  }

  private async findRoot(tx: Db, pullRequestId: string, id: string): Promise<ReviewComment> {
    const root = await tx.reviewComment.findFirst({ where: { id, pullRequestId, inReplyToId: null } });
    if (!root) throw new NotFoundException('thread_not_found');
    return root;
  }

  private async findComment(tx: Db, grant: Grant, number: number, id: string): Promise<ReviewComment> {
    const comment = await tx.reviewComment.findFirst({ where: { id, pullRequest: { repositoryId: grant.resource.repository.id, number } } });
    if (!comment) throw new NotFoundException('comment_not_found');
    if (comment.deletedAt) throw new ConflictException('comment_deleted');
    return comment;
  }

  private async findIn(db: Db, grant: Grant, number: number): Promise<PullRequest> {
    const pr = await db.pullRequest.findUnique({ where: { repositoryId_number: { repositoryId: grant.resource.repository.id, number } } });
    if (!pr) throw new NotFoundException('pull_request_not_found');
    return pr;
  }

  private async gitDir(grant: Grant): Promise<string> {
    const { id } = grant.resource.repository;
    if (!(await this.storage.exists(id))) throw new RepositoryStorageMissingError(`repository ${id} is missing on disk`);
    return this.storage.pathFor(id);
  }

  private async lock(tx: Db, repositoryId: string): Promise<void> {
    const [row] = await tx.$queryRaw<{ is_archived: boolean }[]>`
      SELECT is_archived FROM repositories WHERE id = ${repositoryId}::uuid AND deleted_at IS NULL FOR UPDATE`;
    if (!row) throw new NotFoundException('not_found');
    if (row.is_archived) throw new ForbiddenException('repository_archived');
  }

  private record(
    tx: Db,
    grant: Grant,
    auth: AuthContext,
    action: 'pull_request.reviewed' | 'pull_request.review_dismissed' | 'pull_request.review_comment_deleted',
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
