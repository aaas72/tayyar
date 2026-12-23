import { ConflictException, Inject, Injectable } from '@nestjs/common';
import { PULL_REVIEWER_MAX } from '@tayyar/shared';
import { CodeOwnersService } from '../code-owners/code-owners.service.js';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import type { ClientContext } from '../../core/http/client-context.js';
import type { Db } from '../../core/prisma/prisma.service.js';
import type { Prisma, PullRequest } from '../../generated/prisma/client.js';
import { AuditService, type AuditActor } from '../audit/audit.service.js';
import { BranchProtectionService } from '../branch-protection/branch-protection.service.js';
import { CiTriggerService } from '../ci-trigger/ci-trigger.service.js';
import { CodeSearchTrigger } from '../code-search/code-search.trigger.js';
import { DependencyScanTrigger } from '../security-alerts/dependency-scan.trigger.js';
import { PagesTriggerService } from '../pages/pages-trigger.service.js';
import { GitReader } from '../git/git-reader.js';
import { GitWriter, pullRef } from '../git/git-writer.js';
import { IssueLinksService } from '../issue-links/issue-links.service.js';
import { NotificationWriter } from '../notifications/notification-writer.js';
import { verdictsOf } from '../pull-requests/review-state.js';

const ZERO = /^0+$/;
/** Finished pull requests that get a branch event per deleted / recreated branch. */
const FINISHED_LIMIT = 10;

export interface RefChange {
  ref: string;
  oldOid: string;
  newOid: string;
  /** a branch moved to a commit that does not contain the old one */
  forced: boolean;
}

export interface RefUpdateContext {
  repository: { id: string; namespaceId: string; label: string };
  gitDir: string;
  /** who moved the refs; a direct-push merge is recorded as theirs */
  actor: Extract<AuditActor, { id: string }>;
  transport: 'https' | 'ssh' | 'web' | 'api';
  client?: ClientContext;
}

/** What happened to pull requests, for the pusher's terminal and the caller. */
export interface RefUpdateResult {
  updated: number[];
  merged: number[];
  branchEvents: number[];
}

/**
 * The single place where moved branches reach pull requests (ADR-042 §4):
 * post-receive, the branch API and the web merge call it inside their own
 * transaction, under the repository row lock, after the refs have moved.
 *
 * - source branch moved: head, merge base, refs/pull/<n>/head, `pushed`
 *   event (forced flag), stale approvals dismissed (ADR-043 §7);
 * - target branch now contains the head (direct push): the pull request
 *   is merged by whoever pushed, without a merge method;
 * - source or target deleted / created again: `branch_deleted` /
 *   `branch_restored`.
 */
@Injectable()
export class RefUpdatesService {
  constructor(
    private readonly reader: GitReader,
    private readonly writer: GitWriter,
    private readonly audit: AuditService,
    private readonly notifications: NotificationWriter,
    private readonly protection: BranchProtectionService,
    private readonly issueLinks: IssueLinksService,
    private readonly ci: CiTriggerService,
    private readonly pages: PagesTriggerService,
    private readonly codeSearch: CodeSearchTrigger,
    private readonly dependencyScan: DependencyScanTrigger,
    private readonly codeOwners: CodeOwnersService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async applied(tx: Db, ctx: RefUpdateContext, changes: RefChange[]): Promise<RefUpdateResult> {
    const result: RefUpdateResult = { updated: [], merged: [], branchEvents: [] };
    const branches = changes
      .filter((c) => c.ref.startsWith('refs/heads/') && c.oldOid !== c.newOid)
      .map((c) => ({ ...c, name: c.ref.slice('refs/heads/'.length), created: ZERO.test(c.oldOid), deleted: ZERO.test(c.newOid) }));
    if (branches.length === 0) return result;
    const names = branches.map((b) => b.name);
    await this.finished(tx, ctx, branches, result);
    // CI before pull requests: a pull request trigger on the same commit is then a no-op (ADR-060 §3).
    const ci = { repositoryId: ctx.repository.id, fullName: ctx.repository.label, gitDir: ctx.gitDir };
    for (const b of branches.filter((x) => !x.deleted)) {
      await this.ci.pushed(tx, ci, b.name, b.newOid, ctx.actor.id);
      await this.pages.pushed(tx, ctx.repository.id, b.name, b.newOid);
    }
    // the default branch moved or was deleted: its index follows (ADR-068 §3)
    await this.codeSearch.branchesMoved(tx, ctx.repository.id, names);
    // and its dependency alerts (ADR-074 §4)
    await this.dependencyScan.branchesMoved(tx, ctx.repository.id, names);
    const open = await tx.pullRequest.findMany({
      where: { repositoryId: ctx.repository.id, state: 'OPEN', OR: [{ sourceBranch: { in: names } }, { targetBranch: { in: names } }] },
      orderBy: { number: 'asc' },
    });
    if (open.length === 0) return result;

    // 1. Sources first: a push that moves source and target together must see the new head.
    for (const b of branches) {
      for (const pr of open.filter((p) => p.sourceBranch === b.name)) {
        if (b.deleted) {
          await this.event(tx, pr, ctx, 'branch_deleted', { branch: b.name, role: 'source', oid: b.oldOid });
          result.branchEvents.push(pr.number);
          continue;
        }
        if (b.created) {
          await this.event(tx, pr, ctx, 'branch_restored', { branch: b.name, role: 'source', oid: b.newOid });
          result.branchEvents.push(pr.number);
        }
        if (b.newOid === pr.headSha) continue;
        const targetOid = await this.reader.branchOid(ctx.gitDir, pr.targetBranch);
        const base = (targetOid && (await this.reader.mergeBase(ctx.gitDir, targetOid, b.newOid))) ?? pr.baseSha;
        await tx.pullRequest.update({ where: { id: pr.id }, data: { headSha: b.newOid, baseSha: base } });
        await this.event(tx, pr, ctx, 'pushed', { before: pr.headSha, after: b.newOid, forced: b.forced && !b.created });
        await this.setPullRef(ctx.gitDir, pr.number, b.newOid);
        pr.headSha = b.newOid;
        pr.baseSha = base;
        await this.dismissStale(tx, ctx, pr);
        await this.ci.pullRequest(tx, ci, pr, ctx.actor.id);
        await this.pages.pullRequest(tx, ctx.repository.id, pr);
        // new files may have new owners (ADR-073 §5)
        await this.codeOwners.request(tx, {
          gitDir: ctx.gitDir,
          ctx: await this.codeOwners.contextOf(tx, ctx.repository.id),
          repository: ctx.repository,
          pr,
          actor: ctx.actor,
          ...(ctx.client ? { client: ctx.client } : {}),
          limit: PULL_REVIEWER_MAX,
        });
        result.updated.push(pr.number);
      }
    }

    // 2. Targets: deleted, restored, or now containing the head (merged by a direct push).
    for (const b of branches) {
      for (const pr of open.filter((p) => p.targetBranch === b.name)) {
        if (b.deleted) {
          await this.event(tx, pr, ctx, 'branch_deleted', { branch: b.name, role: 'target', oid: b.oldOid });
          result.branchEvents.push(pr.number);
          continue;
        }
        if (b.created) {
          await this.event(tx, pr, ctx, 'branch_restored', { branch: b.name, role: 'target', oid: b.newOid });
          result.branchEvents.push(pr.number);
        }
        if (await this.reader.isAncestor(ctx.gitDir, pr.headSha, b.newOid)) {
          await this.markMerged(tx, pr, ctx, b.newOid);
          result.merged.push(pr.number);
        }
      }
    }
    return result;
  }

  /**
   * Merged and closed pull requests keep a trace of their source branch
   * ("delete branch" after a merge, restoring it later): only the ones
   * whose head is the commit the branch was deleted at / recreated at.
   */
  private async finished(
    tx: Db,
    ctx: RefUpdateContext,
    branches: { name: string; oldOid: string; newOid: string; created: boolean; deleted: boolean }[],
    result: RefUpdateResult,
  ): Promise<void> {
    for (const b of branches.filter((x) => x.created || x.deleted)) {
      const oid = b.deleted ? b.oldOid : b.newOid;
      const prs = await tx.pullRequest.findMany({
        where: { repositoryId: ctx.repository.id, state: { in: ['MERGED', 'CLOSED'] }, sourceBranch: b.name, headSha: oid },
        orderBy: { number: 'desc' },
        take: FINISHED_LIMIT,
      });
      for (const pr of prs) {
        await this.event(tx, pr, ctx, b.deleted ? 'branch_deleted' : 'branch_restored', { branch: b.name, role: 'source', oid });
        result.branchEvents.push(pr.number);
      }
    }
  }

  /**
   * New commits make standing approvals stale when a rule on the target
   * asks for it (ADR-043 §7): each reviewer's approval on another head is
   * dismissed by the platform. Change requests stay.
   */
  private async dismissStale(tx: Db, ctx: RefUpdateContext, pr: PullRequest): Promise<void> {
    const protection = await this.protection.forBranch(tx, ctx.repository.id, pr.targetBranch);
    if (!protection?.dismissStaleApprovals) return;
    const now = this.clock.now();
    for (const v of (await verdictsOf(tx, pr.id)).values()) {
      if (v.verdict !== 'approved' || !v.reviewId || v.commitSha === pr.headSha) continue;
      await tx.review.update({ where: { id: v.reviewId }, data: { state: 'DISMISSED', dismissedAt: now, dismissReason: 'stale' } });
      await tx.pullRequestEvent.create({
        data: { pullRequestId: pr.id, actorId: null, type: 'review_dismissed', metadata: { reviewer: v.user.username, state: 'approved', reason: 'stale' } },
      });
    }
  }

  /** Points refs/pull/<n>/head at `oid` over whatever is there (CAS against the value read). */
  async setPullRef(gitDir: string, number: number, oid: string): Promise<void> {
    const current = await this.reader.pullRefOid(gitDir, number);
    if (current === oid) return;
    if (!(await this.writer.updateRef(gitDir, pullRef(number), oid, current ?? '0'.repeat(oid.length)))) {
      throw new ConflictException('ref_conflict');
    }
  }

  private async markMerged(tx: Db, pr: PullRequest, ctx: RefUpdateContext, targetOid: string): Promise<void> {
    const now = this.clock.now();
    await tx.pullRequest.update({
      where: { id: pr.id },
      data: { state: 'MERGED', openSourceBranch: null, closedAt: now, mergedAt: now, mergedById: ctx.actor.id },
    });
    // 'contained': the head reached the target through another pull request's merge.
    const via = ctx.transport === 'web' ? 'contained' : 'push';
    await this.event(tx, pr, ctx, 'merged', { via, target: targetOid, head: pr.headSha });
    await this.audit.record(tx, {
      action: 'pull_request.merged',
      actor: ctx.actor,
      target: { type: 'pull_request', id: pr.id },
      namespaceId: ctx.repository.namespaceId,
      repositoryId: ctx.repository.id,
      client: ctx.client,
      metadata: { repository: ctx.repository.label, number: pr.number, via, transport: ctx.transport, head: pr.headSha, target: targetOid },
    });
    await this.notifications.pullRequest(tx, {
      type: 'pull_request.merged',
      repository: { id: ctx.repository.id, label: ctx.repository.label },
      pullRequest: pr,
      actor: ctx.actor,
      recipients: await this.notifications.participants(tx, pr.id),
    });
    // ADR-058 §6: "closes #N" issues close when the merge reached the default branch.
    await this.issueLinks.closeForMerged(tx, { repository: ctx.repository, pullRequest: pr, actor: ctx.actor, client: ctx.client });
  }

  private event(tx: Db, pr: PullRequest, ctx: RefUpdateContext, type: string, metadata: Prisma.InputJsonObject): Promise<unknown> {
    return tx.pullRequestEvent.create({ data: { pullRequestId: pr.id, actorId: ctx.actor.id, type, metadata } });
  }
}
