import { ConflictException, ForbiddenException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { defaultMergeMessage, meetsMergeRole, PULL_COMMIT_LIMIT, type EffectiveProtection, type PullCodeOwners, type MergeMethod, type PullMergeability, type PullRequirements } from '@tayyar/shared';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import type { ClientContext } from '../../core/http/client-context.js';
import { PrismaService, type Db } from '../../core/prisma/prisma.service.js';
import type { PullRequest } from '../../generated/prisma/client.js';
import { AuditService } from '../audit/audit.service.js';
import { auditActorOf, type AuthContext } from '../auth/auth.decorators.js';
import { BranchProtectionService } from '../branch-protection/branch-protection.service.js';
import { CodeOwnersService } from '../code-owners/code-owners.service.js';
import { GitReader } from '../git/git-reader.js';
import { GitWriter } from '../git/git-writer.js';
import { RepositoryStorageMissingError } from '../git/git.errors.js';
import { RepoStorage } from '../git/repo-storage.js';
import { WriteGate } from '../git/write-gate.js';
import { decide } from '../rbac/access-policy.js';
import { AccessService } from '../rbac/access.service.js';
import { assertGranted, type ResourceGrant } from '../rbac/permission.guard.js';
import { IssueLinksService } from '../issue-links/issue-links.service.js';
import { NotificationWriter } from '../notifications/notification-writer.js';
import { RefUpdatesService } from '../ref-updates/ref-updates.service.js';
import type { ResolvedRepository } from '../repositories/repository.resolver.js';
import { verdictsOf } from './review-state.js';

type Grant = ResourceGrant<ResolvedRepository>;

/** 409 merge_conflict with the conflicting paths (ADR-042 §7). */
export class MergeConflictException extends ConflictException {
  constructor(conflicts: string[]) {
    super({ statusCode: 409, error: 'Conflict', message: 'merge_conflict', conflicts });
  }
}

/**
 * Mergeability and merge (ADR-042 §6–7, ADR-021, GIT_ENGINE §7), with the
 * branch protection and review conditions of ADR-043 §9.
 *
 * The whole merge runs under the repository advisory lock and row lock:
 * checks, merge-tree, commit-tree (new objects only), then the target
 * moves by compare-and-swap, and the pull request, its event, audit,
 * pushed_at, notifications and the other pull requests (RefUpdates) are
 * written in the same transaction. Should that transaction fail after the
 * ref moved, the ref is moved back (CAS).
 */
@Injectable()
export class PullMergeService {
  private readonly logger = new Logger(PullMergeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly reader: GitReader,
    private readonly writer: GitWriter,
    private readonly storage: RepoStorage,
    private readonly gate: WriteGate,
    private readonly audit: AuditService,
    private readonly refUpdates: RefUpdatesService,
    private readonly notifications: NotificationWriter,
    private readonly protection: BranchProtectionService,
    private readonly access: AccessService,
    private readonly issueLinks: IssueLinksService,
    private readonly codeOwners: CodeOwnersService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** null for closed and merged pull requests. */
  async mergeability(grant: Grant, pr: PullRequest): Promise<PullMergeability | null> {
    if (pr.state !== 'OPEN') return null;
    const requirements = await this.requirements(this.prisma, grant, pr, await this.protection.forBranch(this.prisma, grant.resource.repository.id, pr.targetBranch));
    const blocked = (reason: NonNullable<PullMergeability['reason']>): PullMergeability => ({ status: 'blocked', reason, conflicts: [], requirements });
    if (grant.resource.repository.isArchived) return blocked('archived');
    if (pr.isDraft) return blocked('draft');
    const gitDir = await this.gitDir(grant);
    if (!(await this.reader.branchOid(gitDir, pr.sourceBranch))) return blocked('source_missing');
    const targetOid = await this.reader.branchOid(gitDir, pr.targetBranch);
    if (!targetOid) return blocked('target_missing');
    const gate = await this.gate.blocked();
    if (gate) return blocked(gate);
    const { conflicts } = await this.writer.mergeTree(gitDir, targetOid, pr.headSha, 'read');
    if (conflicts.length > 0) return { status: 'conflict', reason: null, conflicts, requirements };
    return requirements.satisfied ? { status: 'mergeable', reason: null, conflicts: [], requirements } : blocked('requirements');
  }

  /** Whether the caller's role may merge into the pull request's target (ADR-043 §9). */
  async meetsMergeRole(grant: Grant, pr: PullRequest): Promise<boolean> {
    return meetsMergeRole(await this.protection.forBranch(this.prisma, grant.resource.repository.id, pr.targetBranch), grant.access.role);
  }

  /**
   * Review requirements (ADR-043 §6-9): approvals from users who may still
   * approve (active, review.approve; never the author), on the current
   * head when the rule dismisses stale approvals; standing change requests
   * when the rule blocks on them; every required reviewer approved; every
   * required check `success` on the head commit (ADR-060 §10); with the
   * code owner rule, an approval by one owner of each changed file
   * (ADR-073 §6).
   */
  async requirements(db: Db, grant: Grant, pr: PullRequest, protection: EffectiveProtection | null): Promise<PullRequirements> {
    const required = await db.pullRequestReviewer.findMany({ where: { pullRequestId: pr.id, isRequired: true }, select: { userId: true, user: { select: { username: true } } } });
    const { verdicts, eligible, counts } = await this.approvalsOf(db, grant, pr, protection, required.map((r) => r.userId));
    const approvals = [...verdicts.values()].filter((v) => counts(v.userId)).map((v) => v.user.username);
    const changesRequestedBy = protection?.blockOnChangesRequested
      ? [...verdicts.values()].filter((v) => v.verdict === 'changes_requested' && eligible.has(v.userId)).map((v) => v.user.username)
      : [];
    const pendingRequired = required.filter((r) => !counts(r.userId)).map((r) => r.user.username);
    const requiredApprovals = protection?.requiredApprovals ?? 0;
    const requiredChecks = await this.checks(db, pr, protection?.requiredStatusChecks ?? []);
    const missingChecks = requiredChecks.filter((c) => c.state !== 'success').map((c) => c.context);
    const codeOwners = protection?.requireCodeOwnerReview ? await this.codeOwnerGroups(db, grant, pr, counts) : null;
    return {
      patterns: protection?.patterns ?? [],
      requiredApprovals,
      approvals,
      changesRequestedBy,
      pendingRequired,
      mergeMinRole: protection?.mergeMinRole ?? null,
      requiredChecks,
      missingChecks,
      codeOwners,
      satisfied:
        approvals.length >= requiredApprovals &&
        changesRequestedBy.length === 0 &&
        pendingRequired.length === 0 &&
        missingChecks.length === 0 &&
        (codeOwners === null || (codeOwners.pending.length === 0 && codeOwners.unavailable === null)),
    };
  }

  /**
   * Whose approval counts (ADR-043 §6–7): active users who may still
   * approve, never the author, on the current head when stale approvals
   * are dismissed. `also` adds users without a verdict to check.
   */
  private async approvalsOf(db: Db, grant: Grant, pr: PullRequest, protection: EffectiveProtection | null, also: string[] = []) {
    const verdicts = await verdictsOf(db, pr.id);
    const ids = [...new Set([...verdicts.keys(), ...also])];
    const users = ids.length > 0 ? await db.user.findMany({ where: { id: { in: ids }, status: 'ACTIVE' }, select: { id: true, systemRole: true } }) : [];
    const eligible = new Set<string>();
    for (const u of users) {
      if (u.id === pr.authorId) continue;
      const access = await this.access.resolve({ userId: u.id, systemRole: u.systemRole }, grant.resource.ctx);
      if (decide(access, 'review.approve') === 'allow') eligible.add(u.id);
    }
    const counts = (userId: string): boolean => {
      const v = verdicts.get(userId);
      return !!v && v.verdict === 'approved' && eligible.has(userId) && (!protection?.dismissStaleApprovals || v.commitSha === pr.headSha);
    };
    return { verdicts, eligible, counts };
  }

  /** The changed files and their owners, with whose approval counts now (ADR-073 §7). */
  async codeOwnersOf(grant: Grant, number: number): Promise<PullCodeOwners> {
    const pr = await this.prisma.pullRequest.findUnique({ where: { repositoryId_number: { repositoryId: grant.resource.repository.id, number } } });
    if (!pr) throw new NotFoundException('pull_request_not_found');
    const protection = await this.protection.forBranch(this.prisma, grant.resource.repository.id, pr.targetBranch);
    const ownership = await this.codeOwners.ownership(this.prisma, await this.gitDir(grant), grant.resource.ctx, pr);
    const { counts } = await this.approvalsOf(this.prisma, grant, pr, protection);
    return {
      source: ownership.source,
      files: ownership.files.map((f) => ({ path: f.path, owners: f.owners.map((o) => ({ username: o.username, approved: counts(o.id) })) })),
      truncated: ownership.truncated,
    };
  }

  /**
   * Owner groups still waiting (ADR-073 §6): files with the same owners
   * (author left out) are one group; one counting approval among them is
   * enough. A file without such an owner needs none.
   */
  private async codeOwnerGroups(db: Db, grant: Grant, pr: PullRequest, counts: (userId: string) => boolean): Promise<NonNullable<PullRequirements['codeOwners']>> {
    const ownership = await this.codeOwners.ownership(db, await this.gitDir(grant), grant.resource.ctx, pr);
    if (ownership.truncated) return { pending: [], unavailable: 'too_many_files' };
    const groups = new Map<string, { owners: { id: string; username: string }[]; files: string[] }>();
    for (const f of ownership.files) {
      if (f.owners.length === 0) continue;
      const key = f.owners.map((o) => o.id).sort().join(',');
      const g = groups.get(key) ?? { owners: f.owners, files: [] };
      g.files.push(f.path);
      groups.set(key, g);
    }
    const pending = [...groups.values()]
      .filter((g) => !g.owners.some((o) => counts(o.id)))
      .map((g) => ({ owners: g.owners.map((o) => o.username), files: g.files.length, sample: g.files.slice(0, 5) }));
    return { pending, unavailable: null };
  }

  /** The latest state of each required context on the head commit (ADR-060 §10); a new head starts empty. */
  private async checks(db: Db, pr: PullRequest, contexts: string[]): Promise<PullRequirements['requiredChecks']> {
    if (contexts.length === 0) return [];
    const rows = await db.commitStatus.findMany({
      where: { repositoryId: pr.repositoryId, sha: pr.headSha, context: { in: contexts } },
      orderBy: [{ context: 'asc' }, { createdAt: 'desc' }, { id: 'desc' }],
      distinct: ['context'],
      select: { context: true, state: true },
    });
    const latest = new Map(rows.map((r) => [r.context, r.state.toLowerCase() as 'pending' | 'success' | 'failure' | 'error']));
    return contexts.map((context) => ({ context, state: latest.get(context) ?? null }));
  }

  async merge(grant: Grant, auth: AuthContext, number: number, req: { method: MergeMethod; expectedHeadOid: string; message?: string }, client: ClientContext): Promise<void> {
    assertGranted(grant, 'pull_request.merge');
    const repositoryId = grant.resource.repository.id;
    const gitDir = await this.gitDir(grant);
    await this.gate.assertWritable();

    let moved: { ref: string; from: string; to: string } | null = null;
    try {
      await this.prisma.$transaction(
        async (tx) => {
          await this.lock(tx, repositoryId);
          const pr = await tx.pullRequest.findUnique({ where: { repositoryId_number: { repositoryId, number } } });
          if (!pr) throw new NotFoundException('pull_request_not_found');
          this.assertMergeable(pr, req.expectedHeadOid);
          // Branch protection and reviews, read under the lock every review write takes too (ADR-043 §9).
          const protection = await this.protection.forBranch(tx, repositoryId, pr.targetBranch);
          if (!meetsMergeRole(protection, grant.access.role)) throw new ForbiddenException('merge_role_required');
          const requirements = await this.requirements(tx, grant, pr, protection);
          if (!requirements.satisfied) {
            const reasons = [
              ...(requirements.approvals.length < requirements.requiredApprovals ? ['approvals_required'] : []),
              ...(requirements.changesRequestedBy.length > 0 ? ['changes_requested'] : []),
              ...(requirements.pendingRequired.length > 0 ? ['required_reviewers'] : []),
              ...(requirements.missingChecks.length > 0 ? ['status_checks'] : []),
              ...(requirements.codeOwners && (requirements.codeOwners.pending.length > 0 || requirements.codeOwners.unavailable) ? ['code_owners'] : []),
            ];
            throw new ConflictException({ statusCode: 409, error: 'Conflict', message: 'merge_blocked', reasons, requirements });
          }
          const sourceOid = await this.reader.branchOid(gitDir, pr.sourceBranch);
          if (!sourceOid) throw new ConflictException('source_missing');
          if (sourceOid !== pr.headSha) throw new ConflictException('head_changed');
          const targetOid = await this.reader.branchOid(gitDir, pr.targetBranch);
          if (!targetOid) throw new ConflictException('target_missing');

          const { tree, conflicts } = await this.writer.mergeTree(gitDir, targetOid, pr.headSha);
          if (conflicts.length > 0) throw new MergeConflictException(conflicts);
          const now = this.clock.now();
          const commit = await this.writer.commitTree(gitDir, {
            tree,
            parents: req.method === 'merge' ? [targetOid, pr.headSha] : [targetOid],
            message: req.message ?? (await this.defaultMessage(gitDir, pr, req.method, targetOid)),
            author: { name: auth.user.displayName, email: auth.user.email },
            date: now,
          });
          // A push does not wait for this lock: the compare-and-swap catches one that landed meanwhile.
          const ref = `refs/heads/${pr.targetBranch}`;
          if (!(await this.writer.updateRef(gitDir, ref, commit, targetOid))) throw new ConflictException('target_changed');
          moved = { ref, from: targetOid, to: commit };
          await this.publish(tx, grant, auth, pr, { method: req.method, commit, targetOid, now, client, gitDir, ref });
        },
        { maxWait: 10_000, timeout: 60_000 },
      );
    } catch (error) {
      const m = moved as { ref: string; from: string; to: string } | null;
      if (m && !(await this.writer.updateRef(gitDir, m.ref, m.from, m.to))) {
        this.logger.error(`merge of pull request #${number} failed after ${m.ref} moved; the ref could not be moved back`);
      }
      throw error;
    }
  }

  private assertMergeable(pr: PullRequest, expectedHeadOid: string): void {
    if (pr.state !== 'OPEN') throw new ConflictException(pr.state === 'MERGED' ? 'pull_request_merged' : 'pull_request_not_open');
    if (pr.isDraft) throw new ConflictException('pull_request_draft');
    if (pr.headSha !== expectedHeadOid) throw new ConflictException('head_changed');
  }

  private async publish(
    tx: Db,
    grant: Grant,
    auth: AuthContext,
    pr: PullRequest,
    m: { method: MergeMethod; commit: string; targetOid: string; now: Date; client: ClientContext; gitDir: string; ref: string },
  ): Promise<void> {
    const { resource } = grant;
    const actor = auditActorOf(auth) as Extract<ReturnType<typeof auditActorOf>, { id: string }>;
    await tx.pullRequest.update({
      where: { id: pr.id },
      data: {
        state: 'MERGED',
        openSourceBranch: null,
        mergeMethod: m.method === 'merge' ? 'MERGE' : 'SQUASH',
        mergeCommitSha: m.commit,
        mergedById: auth.user.id,
        mergedAt: m.now,
        closedAt: m.now,
      },
    });
    await tx.pullRequestEvent.create({
      data: { pullRequestId: pr.id, actorId: auth.user.id, type: 'merged', metadata: { via: 'web', method: m.method, commit: m.commit, head: pr.headSha } },
    });
    await tx.repository.update({ where: { id: resource.repository.id }, data: { pushedAt: m.now, isEmpty: false } });
    const common = { actor, namespaceId: resource.namespaceId, repositoryId: resource.repository.id, client: m.client };
    await this.audit.record(tx, {
      ...common,
      action: 'pull_request.merged',
      target: { type: 'pull_request', id: pr.id },
      metadata: { repository: resource.label, number: pr.number, via: 'web', method: m.method, commit: m.commit, head: pr.headSha },
    });
    // The ref update leaves the same trace as a push (GIT_ENGINE: web merges and pushes alike).
    await this.audit.record(tx, {
      ...common,
      action: 'git.push',
      target: { type: 'repository', id: resource.repository.id },
      metadata: { repository: resource.label, transport: 'web', refCount: 1, refs: [{ ref: m.ref, oldOid: m.targetOid, newOid: m.commit, forced: false }] },
    });
    await this.notifications.pullRequest(tx, {
      type: 'pull_request.merged',
      repository: { id: resource.repository.id, label: resource.label },
      pullRequest: pr,
      actor: { id: auth.user.id, username: auth.user.username },
      recipients: await this.notifications.participants(tx, pr.id),
    });
    await this.issueLinks.closeForMerged(tx, {
      repository: { id: resource.repository.id, namespaceId: resource.namespaceId, label: resource.label },
      pullRequest: pr,
      actor,
      client: m.client,
    });
    // Other pull requests whose head the target now contains are merged too.
    await this.refUpdates.applied(
      tx,
      { repository: { id: resource.repository.id, namespaceId: resource.namespaceId, label: resource.label }, gitDir: m.gitDir, actor, transport: 'web', client: m.client },
      [{ ref: m.ref, oldOid: m.targetOid, newOid: m.commit, forced: false }],
    );
  }

  private async defaultMessage(gitDir: string, pr: PullRequest, method: MergeMethod, targetOid: string): Promise<string> {
    const info = { number: pr.number, title: pr.title, source: pr.sourceBranch };
    if (method === 'merge') return defaultMergeMessage('merge', info);
    const commits = await this.reader.log(gitDir, [pr.headSha, `^${targetOid}`], { limit: PULL_COMMIT_LIMIT });
    return defaultMergeMessage('squash', info, commits.reverse().map((c) => c.subject));
  }

  private async gitDir(grant: Grant): Promise<string> {
    const { id } = grant.resource.repository;
    if (!(await this.storage.exists(id))) throw new RepositoryStorageMissingError(`repository ${id} is missing on disk`);
    return this.storage.pathFor(id);
  }

  /** Advisory lock for merges (GIT_ENGINE §7, DATABASE_DESIGN §3) and the row lock the other writers take. */
  private async lock(tx: Db, repositoryId: string): Promise<void> {
    await tx.$queryRaw`SELECT 1 AS ok FROM pg_advisory_xact_lock(hashtextextended(${repositoryId}::text, 0))`;
    const [row] = await tx.$queryRaw<{ is_archived: boolean }[]>`
      SELECT is_archived FROM repositories WHERE id = ${repositoryId}::uuid AND deleted_at IS NULL FOR UPDATE`;
    if (!row) throw new NotFoundException('not_found');
    if (row.is_archived) throw new ForbiddenException('repository_archived');
  }
}
