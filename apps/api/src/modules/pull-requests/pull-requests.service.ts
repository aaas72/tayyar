import { extractMentions, PULL_REVIEWER_MAX } from '@tayyar/shared';
import { ConflictException, ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import {
  PULL_COMMIT_LIMIT,
  PULL_PAGE_SIZE,
  type CreatePullRequest,
  type PullCommits,
  type PullFiles,
  type PullRequest as PullRequestDto,
  type PullRequestDetail,
  type PullRequestList,
  type PullViewer,
  type UpdatePullRequest,
} from '@tayyar/shared';
import type { ClientContext } from '../../core/http/client-context.js';
import { PrismaService, type Db } from '../../core/prisma/prisma.service.js';
import { Prisma, type PullRequest } from '../../generated/prisma/client.js';
import { AuditService, type AuditAction } from '../audit/audit.service.js';
import { auditActorOf, type AuthContext } from '../auth/auth.decorators.js';
import { CodeOwnersService } from '../code-owners/code-owners.service.js';
import { GitReader } from '../git/git-reader.js';
import { RepositoryStorageMissingError } from '../git/git.errors.js';
import { RepoStorage } from '../git/repo-storage.js';
import { WriteGate } from '../git/write-gate.js';
import { decide } from '../rbac/access-policy.js';
import { assertGranted, type ResourceGrant } from '../rbac/permission.guard.js';
import { IssueLinksService } from '../issue-links/issue-links.service.js';
import { MentionService } from '../mentions/mention.service.js';
import { NotificationWriter } from '../notifications/notification-writer.js';
import { CiTriggerService, type CiRepositoryContext } from '../ci-trigger/ci-trigger.service.js';
import { PagesTriggerService } from '../pages/pages-trigger.service.js';
import { RefUpdatesService } from '../ref-updates/ref-updates.service.js';
import { reviewersOf } from './pull-conversation.service.js';
import { PullMergeService } from './pull-merge.service.js';
import type { Permission } from '../rbac/permissions.js';
import type { ResolvedRepository } from '../repositories/repository.resolver.js';

type Grant = ResourceGrant<ResolvedRepository>;

const USER_REF = { select: { username: true, displayName: true } } as const;
const WITH_USERS = { author: USER_REF, mergedBy: USER_REF } as const;
type PullWithUsers = Prisma.PullRequestGetPayload<{ include: typeof WITH_USERS }>;

const isUniqueViolation = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

/** Row shape → API shape (lower-case states, oids). */
export function toPullDto(pr: PullWithUsers): PullRequestDto {
  return {
    number: pr.number,
    title: pr.title,
    body: pr.body,
    // candidates; MentionsInterceptor keeps existing users (ADR-070 §8)
    mentions: extractMentions(pr.body),
    state: pr.state === 'OPEN' ? 'open' : pr.state === 'CLOSED' ? 'closed' : 'merged',
    isDraft: pr.isDraft,
    author: pr.author,
    source: pr.sourceBranch,
    target: pr.targetBranch,
    headOid: pr.headSha,
    baseOid: pr.baseSha,
    mergeMethod: pr.mergeMethod === null ? null : pr.mergeMethod === 'MERGE' ? 'merge' : 'squash',
    mergeCommitOid: pr.mergeCommitSha,
    mergedBy: pr.mergedBy,
    mergedAt: pr.mergedAt?.toISOString() ?? null,
    closedAt: pr.closedAt?.toISOString() ?? null,
    createdAt: pr.createdAt.toISOString(),
    updatedAt: pr.updatedAt.toISOString(),
  };
}

/**
 * Pull request lifecycle (ADR-042 §1–3, §8): create, list, detail, edit,
 * close, reopen, commits and files. The guard has decided repository.read
 * (or pull_request.create for create); every write checks the rule of
 * §8 again here, takes the repository row lock (against a concurrent
 * archive, delete or numbering) and refuses on an archived repository.
 */
@Injectable()
export class PullRequestsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reader: GitReader,
    private readonly storage: RepoStorage,
    private readonly gate: WriteGate,
    private readonly audit: AuditService,
    private readonly refUpdates: RefUpdatesService,
    private readonly ci: CiTriggerService,
    private readonly pages: PagesTriggerService,
    private readonly merges: PullMergeService,
    private readonly notifications: NotificationWriter,
    private readonly issueLinks: IssueLinksService,
    private readonly mentions: MentionService,
    private readonly codeOwners: CodeOwnersService,
  ) {}

  async list(grant: Grant, state: 'open' | 'closed' | 'all', page: number): Promise<PullRequestList> {
    const repositoryId = grant.resource.repository.id;
    const where: Prisma.PullRequestWhereInput = {
      repositoryId,
      ...(state === 'open' ? { state: 'OPEN' } : state === 'closed' ? { state: { in: ['CLOSED', 'MERGED'] } } : {}),
    };
    const [items, total, open, all] = await this.prisma.$transaction([
      this.prisma.pullRequest.findMany({
        where,
        include: WITH_USERS,
        orderBy: { number: 'desc' },
        skip: (page - 1) * PULL_PAGE_SIZE,
        take: PULL_PAGE_SIZE,
      }),
      this.prisma.pullRequest.count({ where }),
      this.prisma.pullRequest.count({ where: { repositoryId, state: 'OPEN' } }),
      this.prisma.pullRequest.count({ where: { repositoryId } }),
    ]);
    return {
      items: items.map((pr) => {
        const { body: _body, ...rest } = toPullDto(pr);
        return rest;
      }),
      page,
      pageSize: PULL_PAGE_SIZE,
      total,
      counts: { open, closed: all - open },
    };
  }

  async create(grant: Grant, auth: AuthContext, body: CreatePullRequest & { body: string; draft: boolean }, client: ClientContext): Promise<PullRequestDetail> {
    assertGranted(grant, 'pull_request.create');
    this.mentions.check(body.body);
    const gitDir = await this.gitDir(grant);
    await this.gate.assertWritable();
    const headOid = await this.reader.branchOid(gitDir, body.source);
    if (!headOid) throw new UnprocessableEntityException('source_not_found');
    const targetOid = await this.reader.branchOid(gitDir, body.target);
    if (!targetOid) throw new UnprocessableEntityException('target_not_found');
    const baseOid = await this.reader.mergeBase(gitDir, targetOid, headOid);
    if (!baseOid) throw new UnprocessableEntityException('no_common_history');
    if ((await this.reader.aheadBehind(gitDir, targetOid, headOid)).ahead === 0) throw new UnprocessableEntityException('no_new_commits');

    const repositoryId = grant.resource.repository.id;
    let number: number;
    try {
      number = await this.prisma.$transaction(async (tx) => {
        await this.lock(tx, repositoryId);
        const open = await tx.pullRequest.findFirst({
          where: { repositoryId, openSourceBranch: body.source, targetBranch: body.target },
          select: { number: true },
        });
        if (open) throw new ConflictException('pull_request_exists');
        // Numbering under the row lock, in the same transaction (DATABASE_DESIGN §3).
        const [{ number: next }] = await tx.$queryRaw<{ number: number }[]>`
          UPDATE repositories SET next_number = next_number + 1
          WHERE id = ${repositoryId}::uuid RETURNING next_number - 1 AS number`;
        const pr = await tx.pullRequest.create({
          data: {
            repositoryId,
            number: next,
            title: body.title,
            body: body.body,
            authorId: auth.user.id,
            sourceBranch: body.source,
            targetBranch: body.target,
            openSourceBranch: body.source,
            headSha: headOid,
            baseSha: baseOid,
            isDraft: body.draft,
          },
        });
        await this.event(tx, pr.id, auth.user.id, 'opened', { head: headOid, base: baseOid });
        await this.issueLinks.sync(tx, pr, auth.user.id);
        await this.ci.pullRequest(tx, this.ciContext(grant, gitDir), pr, auth.user.id);
        await this.pages.pullRequest(tx, grant.resource.repository.id, pr);
        await this.record(tx, grant, auth, 'pull_request.created', pr, client, { source: body.source, target: body.target, draft: body.draft });
        await this.mentions.record(tx, grant, { thread: { kind: 'pull_request', id: pr.id, number: next, title: pr.title }, source: { kind: 'body' }, actor: { id: auth.user.id, username: auth.user.username }, text: pr.body });
        await this.refUpdates.setPullRef(gitDir, next, headOid);
        await this.askCodeOwners(tx, grant, auth, gitDir, pr, client);
        return next;
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('pull_request_exists');
      throw error;
    }
    return this.detail(grant, auth, number);
  }

  private async askCodeOwners(tx: Db, grant: Grant, auth: AuthContext, gitDir: string, pr: PullRequest, client: ClientContext): Promise<void> {
    const { repository, namespaceId, label, ctx } = grant.resource;
    await this.codeOwners.request(tx, {
      gitDir,
      ctx,
      repository: { id: repository.id, namespaceId, label },
      pr,
      actor: { type: auth.via === 'pat' ? 'TOKEN' : 'USER', id: auth.user.id, username: auth.user.username },
      client,
      limit: PULL_REVIEWER_MAX,
    });
  }

  private ciContext(grant: Grant, gitDir: string): CiRepositoryContext {
    return { repositoryId: grant.resource.repository.id, fullName: grant.resource.label, gitDir };
  }

  async detail(grant: Grant, auth: AuthContext, number: number): Promise<PullRequestDetail> {
    const pr = await this.find(grant, number);
    const gitDir = await this.gitDir(grant);
    const sourceOid = await this.reader.branchOid(gitDir, pr.sourceBranch);
    const targetOid = await this.reader.branchOid(gitDir, pr.targetBranch);
    const base = await this.currentBase(gitDir, pr, targetOid);
    const { ahead } = await this.reader.aheadBehind(gitDir, base, pr.headSha);
    return {
      ...toPullDto(pr),
      sourceExists: sourceOid !== null,
      targetExists: targetOid !== null,
      commitCount: ahead,
      mergeability: await this.merges.mergeability(grant, pr),
      reviewers: await reviewersOf(this.prisma, pr),
      viewer: this.viewer(grant, auth, pr, await this.merges.meetsMergeRole(grant, pr)),
    };
  }

  async update(grant: Grant, auth: AuthContext, number: number, change: UpdatePullRequest, client: ClientContext): Promise<PullRequestDetail> {
    if (change.body !== undefined) this.mentions.check(change.body);
    await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, grant.resource.repository.id);
      const pr = await this.findIn(tx, grant, number);
      if (!this.canEdit(grant, auth, pr)) throw new ForbiddenException('insufficient_permission');
      const data: Prisma.PullRequestUpdateInput = {};
      const changed: string[] = [];
      if (change.title !== undefined && change.title !== pr.title) {
        data.title = change.title;
        changed.push('title');
        await this.event(tx, pr.id, auth.user.id, 'title_changed', { from: pr.title, to: change.title });
      }
      if (change.body !== undefined && change.body !== pr.body) {
        data.body = change.body;
        changed.push('body');
        await this.issueLinks.sync(tx, { ...pr, body: change.body }, auth.user.id);
      }
      if (change.draft !== undefined && change.draft !== pr.isDraft) {
        if (pr.state !== 'OPEN') throw new ConflictException('pull_request_not_open');
        data.isDraft = change.draft;
        changed.push('draft');
        await this.event(tx, pr.id, auth.user.id, change.draft ? 'converted_to_draft' : 'ready_for_review', {});
      }
      if (changed.length === 0) return;
      const updated = await tx.pullRequest.update({ where: { id: pr.id }, data });
      // ready for review: the code owners are asked now (ADR-073 §5)
      if (change.draft === false) await this.askCodeOwners(tx, grant, auth, await this.gitDir(grant), updated, client);
      // The body is user content: the audit record names the fields, not the text.
      await this.record(tx, grant, auth, 'pull_request.updated', pr, client, { fields: changed });
      // only names new to the body are told (ADR-070 §3)
      if (changed.includes('body')) {
        await this.mentions.record(tx, grant, { thread: { kind: 'pull_request', id: pr.id, number: pr.number, title: updated.title }, source: { kind: 'body' }, actor: { id: auth.user.id, username: auth.user.username }, text: updated.body });
      }
    });
    return this.detail(grant, auth, number);
  }

  async close(grant: Grant, auth: AuthContext, number: number, client: ClientContext): Promise<PullRequestDetail> {
    await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, grant.resource.repository.id);
      const pr = await this.findIn(tx, grant, number);
      if (!this.canCloseOrReopen(grant, auth, pr)) throw new ForbiddenException('insufficient_permission');
      if (pr.state !== 'OPEN') throw new ConflictException('pull_request_not_open');
      await tx.pullRequest.update({ where: { id: pr.id }, data: { state: 'CLOSED', openSourceBranch: null, closedAt: new Date() } });
      await this.event(tx, pr.id, auth.user.id, 'closed', {});
      await this.record(tx, grant, auth, 'pull_request.closed', pr, client, {});
      await this.notifications.pullRequest(tx, {
        type: 'pull_request.closed',
        repository: { id: grant.resource.repository.id, label: grant.resource.label },
        pullRequest: pr,
        actor: { id: auth.user.id, username: auth.user.username },
        recipients: await this.notifications.participants(tx, pr.id),
      });
    });
    return this.detail(grant, auth, number);
  }

  /**
   * Reopen a closed (not merged) pull request: both branches must exist, the
   * source must still be ahead, and no other open pull request may use the
   * same pair. Head and refs/pull/<n>/head follow the source branch.
   */
  async reopen(grant: Grant, auth: AuthContext, number: number, client: ClientContext): Promise<PullRequestDetail> {
    const gitDir = await this.gitDir(grant);
    await this.gate.assertWritable();
    try {
      await this.prisma.$transaction(async (tx) => {
        await this.lock(tx, grant.resource.repository.id);
        const pr = await this.findIn(tx, grant, number);
        if (!this.canCloseOrReopen(grant, auth, pr)) throw new ForbiddenException('insufficient_permission');
        if (pr.state !== 'CLOSED') throw new ConflictException(pr.state === 'MERGED' ? 'pull_request_merged' : 'pull_request_not_closed');
        const headOid = await this.reader.branchOid(gitDir, pr.sourceBranch);
        if (!headOid) throw new UnprocessableEntityException('source_not_found');
        const targetOid = await this.reader.branchOid(gitDir, pr.targetBranch);
        if (!targetOid) throw new UnprocessableEntityException('target_not_found');
        const baseOid = await this.reader.mergeBase(gitDir, targetOid, headOid);
        if (!baseOid) throw new UnprocessableEntityException('no_common_history');
        if ((await this.reader.aheadBehind(gitDir, targetOid, headOid)).ahead === 0) throw new UnprocessableEntityException('no_new_commits');
        await tx.pullRequest.update({
          where: { id: pr.id },
          data: { state: 'OPEN', openSourceBranch: pr.sourceBranch, closedAt: null, headSha: headOid, baseSha: baseOid },
        });
        await this.event(tx, pr.id, auth.user.id, 'reopened', headOid === pr.headSha ? {} : { before: pr.headSha, after: headOid });
        await this.ci.pullRequest(tx, this.ciContext(grant, gitDir), { ...pr, headSha: headOid }, auth.user.id);
        await this.pages.pullRequest(tx, grant.resource.repository.id, { ...pr, headSha: headOid });
        await this.record(tx, grant, auth, 'pull_request.reopened', pr, client, {});
        await this.refUpdates.setPullRef(gitDir, pr.number, headOid);
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('pull_request_exists');
      throw error;
    }
    return this.detail(grant, auth, number);
  }

  /** Commits of the pull request, oldest first (at most PULL_COMMIT_LIMIT, the newest). */
  async commits(grant: Grant, number: number): Promise<PullCommits> {
    const pr = await this.find(grant, number);
    const gitDir = await this.gitDir(grant);
    const base = await this.currentBase(gitDir, pr, await this.reader.branchOid(gitDir, pr.targetBranch));
    const commits = await this.reader.log(gitDir, [pr.headSha, `^${base}`], { limit: PULL_COMMIT_LIMIT + 1 });
    return { commits: commits.slice(0, PULL_COMMIT_LIMIT).reverse(), truncated: commits.length > PULL_COMMIT_LIMIT };
  }

  /** Changes from the merge base to the head (three-dot), with the ADR-040 §12 limits. */
  async files(grant: Grant, number: number): Promise<PullFiles> {
    const pr = await this.find(grant, number);
    const gitDir = await this.gitDir(grant);
    const base = await this.currentBase(gitDir, pr, await this.reader.branchOid(gitDir, pr.targetBranch));
    return { baseOid: base, headOid: pr.headSha, diff: await this.reader.diff(gitDir, base, pr.headSha) };
  }

  // --- rules (ADR-042 §8) -----------------------------------------------------

  private has(grant: Grant, permission: Permission): boolean {
    return decide(grant.access, permission) === 'allow';
  }

  /** Title, body, draft: the author while they may still open pull requests, or repository.settings. */
  private canEdit(grant: Grant, auth: AuthContext, pr: PullRequest): boolean {
    if (grant.resource.repository.isArchived) return false;
    return (pr.authorId === auth.user.id && this.has(grant, 'pull_request.create')) || this.has(grant, 'repository.settings');
  }

  /** Close and reopen: the author (still a developer) or whoever may merge. */
  private canCloseOrReopen(grant: Grant, auth: AuthContext, pr: PullRequest): boolean {
    if (grant.resource.repository.isArchived) return false;
    return (pr.authorId === auth.user.id && this.has(grant, 'pull_request.create')) || this.has(grant, 'pull_request.merge');
  }

  /** `mergeRole`: the target's protection lets the caller's role merge (ADR-043 §9). */
  private viewer(grant: Grant, auth: AuthContext, pr: PullRequest, mergeRole: boolean): PullViewer {
    const open = pr.state === 'OPEN';
    return {
      canEdit: this.canEdit(grant, auth, pr),
      canClose: open && this.canCloseOrReopen(grant, auth, pr),
      canReopen: pr.state === 'CLOSED' && this.canCloseOrReopen(grant, auth, pr),
      canMerge: open && !pr.isDraft && this.has(grant, 'pull_request.merge') && mergeRole,
      canComment: this.has(grant, 'comment.create'),
      canRequestReviewers: open && this.has(grant, 'pull_request.create'),
      canReview: open && this.has(grant, 'comment.create'),
      canApprove: open && pr.authorId !== auth.user.id && this.has(grant, 'review.approve'),
      canManageReviews: this.has(grant, 'repository.settings'),
    };
  }

  // --- helpers -----------------------------------------------------------------

  /**
   * Open: merge base of the head and the target as it is now (the target may
   * have moved). Closed, merged or target gone: the recorded base.
   */
  private async currentBase(gitDir: string, pr: PullRequest, targetOid: string | null): Promise<string> {
    if (pr.state !== 'OPEN' || !targetOid) return pr.baseSha;
    return (await this.reader.mergeBase(gitDir, targetOid, pr.headSha)) ?? pr.baseSha;
  }

  private async find(grant: Grant, number: number): Promise<PullWithUsers> {
    const pr = await this.prisma.pullRequest.findUnique({
      where: { repositoryId_number: { repositoryId: grant.resource.repository.id, number } },
      include: WITH_USERS,
    });
    if (pr) return pr;
    // ADR-058 §2: one number per repository; the UI follows an issue number to the issue.
    if (await this.prisma.issue.findUnique({ where: { repositoryId_number: { repositoryId: grant.resource.repository.id, number } }, select: { id: true } })) {
      throw new NotFoundException({ statusCode: 404, error: 'Not Found', message: 'is_issue', redirect: 'issue' });
    }
    throw new NotFoundException('pull_request_not_found');
  }

  private async findIn(tx: Db, grant: Grant, number: number): Promise<PullRequest> {
    const pr = await tx.pullRequest.findUnique({ where: { repositoryId_number: { repositoryId: grant.resource.repository.id, number } } });
    if (!pr) throw new NotFoundException('pull_request_not_found');
    return pr;
  }

  private async gitDir(grant: Grant): Promise<string> {
    const { id } = grant.resource.repository;
    if (!(await this.storage.exists(id))) throw new RepositoryStorageMissingError(`repository ${id} is missing on disk`);
    return this.storage.pathFor(id);
  }

  /** Row lock; archived or deleted meanwhile = refused like the guard would. */
  private async lock(tx: Db, repositoryId: string): Promise<void> {
    const [row] = await tx.$queryRaw<{ is_archived: boolean }[]>`
      SELECT is_archived FROM repositories WHERE id = ${repositoryId}::uuid AND deleted_at IS NULL FOR UPDATE`;
    if (!row) throw new NotFoundException('not_found');
    if (row.is_archived) throw new ForbiddenException('repository_archived');
  }

  private event(tx: Db, pullRequestId: string, actorId: string | null, type: string, metadata: Prisma.InputJsonObject): Promise<unknown> {
    return tx.pullRequestEvent.create({ data: { pullRequestId, actorId, type, metadata } });
  }

  private record(
    tx: Db,
    grant: Grant,
    auth: AuthContext,
    action: AuditAction,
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
