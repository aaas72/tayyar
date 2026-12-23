import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  CI_CONFIG_PATH,
  CI_LOG_PAGE_MAX_BYTES,
  CI_RUN_PAGE_SIZE,
  combineStatuses,
  type CiLog,
  type CiRun,
  type CiRunList,
  type CiRunListQuery,
  type CommitStatusBatch,
  type CommitStatuses,
  type CommitStatusStateName,
} from '@tayyar/shared';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import type { ClientContext } from '../../core/http/client-context.js';
import { PrismaService, type Db } from '../../core/prisma/prisma.service.js';
import type { CiState, Prisma } from '../../generated/prisma/client.js';
import { AuditService } from '../audit/audit.service.js';
import { auditActorOf, type AuthContext } from '../auth/auth.decorators.js';
import { CiTriggerService } from '../ci-trigger/ci-trigger.service.js';
import { GitReader } from '../git/git-reader.js';
import { lockRepository } from '../issues/issue-support.js';
import { RepoStorage } from '../git/repo-storage.js';
import { decide } from '../rbac/access-policy.js';
import type { ResourceGrant } from '../rbac/permission.guard.js';
import type { ResolvedRepository } from '../repositories/repository.resolver.js';
import { CiRunnerService } from './ci-runner.service.js';
import { textParams } from '../../core/i18n/server-text.js';
import { RUN_SUMMARY, commitStatus, job, runSummary, type CiRunDto } from './ci-dto.js';

type Grant = ResourceGrant<ResolvedRepository>;
const ACTIVE: CiState[] = ['QUEUED', 'RUNNING'];
const SHA = /^([0-9a-f]{40}|[0-9a-f]{64})$/;

/**
 * Runs, jobs, logs and commit statuses as users see them (ADR-060 §9-14).
 * Reading needs repository.read; re-running and cancelling need ci.run.
 */
@Injectable()
export class CiService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly trigger: CiTriggerService,
    private readonly runner: CiRunnerService,
    private readonly reader: GitReader,
    private readonly storage: RepoStorage,
    private readonly audit: AuditService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async list(grant: Grant, q: CiRunListQuery): Promise<CiRunList> {
    const repo = grant.resource.repository;
    const where: Prisma.CiRunWhereInput = {
      repositoryId: repo.id,
      ...(q.branch ? { branch: q.branch } : {}),
      ...(q.state ? { state: q.state.toUpperCase() as CiState } : {}),
    };
    const [rows, total, hasConfig] = await Promise.all([
      this.prisma.ciRun.findMany({ where, include: RUN_SUMMARY, orderBy: { number: 'desc' }, skip: (q.page - 1) * CI_RUN_PAGE_SIZE, take: CI_RUN_PAGE_SIZE }),
      this.prisma.ciRun.count({ where }),
      this.hasConfig(repo.id, repo.defaultBranch),
    ]);
    return { items: rows.map(runSummary), page: q.page, pageSize: CI_RUN_PAGE_SIZE, total, hasConfig, canRun: this.canRun(grant) };
  }

  async get(grant: Grant, number: number): Promise<CiRunDto> {
    const row = await this.prisma.ciRun.findUnique({
      where: { repositoryId_number: { repositoryId: grant.resource.repository.id, number } },
      include: { ...RUN_SUMMARY, rerunOf: { select: { number: true } }, jobs: { include: { steps: { orderBy: { index: 'asc' } }, pagesBuilds: { select: { state: true, error: true, errorParams: true }, orderBy: { createdAt: 'desc' }, take: 1 } }, orderBy: [{ createdAt: 'asc' }, { position: 'asc' }] } },
    });
    if (!row) throw new NotFoundException('ci_run_not_found');
    return { ...runSummary(row), configError: row.configError, configErrorParams: textParams(row.configErrorParams), rerunOf: row.rerunOf?.number ?? null, jobs: row.jobs.map(job), canRun: this.canRun(grant) };
  }

  /** Log chunks after `after`, at most CI_LOG_PAGE_MAX_BYTES (a single larger chunk still comes whole). */
  async log(grant: Grant, jobId: string, after: number): Promise<CiLog> {
    const row = await this.prisma.ciJob.findFirst({ where: { id: jobId, run: { repositoryId: grant.resource.repository.id } }, select: { state: true } });
    if (!row) throw new NotFoundException('ci_job_not_found');
    // The state first: chunks a finished job has are all it will ever have.
    const done = !ACTIVE.includes(row.state);
    const rows = await this.prisma.ciLogChunk.findMany({ where: { jobId, seq: { gt: after } }, orderBy: { seq: 'asc' }, take: 200 });
    const chunks: CiLog['chunks'] = [];
    let bytes = 0;
    for (const c of rows) {
      const size = Buffer.byteLength(c.content);
      if (chunks.length > 0 && bytes + size > CI_LOG_PAGE_MAX_BYTES) break;
      chunks.push({ seq: c.seq, step: c.stepIndex, content: c.content });
      bytes += size;
    }
    return { chunks, done, more: chunks.length < rows.length || rows.length === 200 };
  }

  async rerun(grant: Grant, auth: AuthContext, number: number, client: ClientContext): Promise<CiRun> {
    const repo = grant.resource.repository;
    const created = await this.prisma.$transaction(async (tx) => {
      await lockRepository(tx, repo.id);
      const run = await this.locked(tx, repo.id, number);
      if (ACTIVE.includes(run.state)) throw new ConflictException('ci_run_active');
      const next = await this.trigger.rerun(tx, { repositoryId: repo.id, fullName: grant.resource.label, gitDir: this.storage.pathFor(repo.id) }, run, auth.user.id);
      await this.record(tx, grant, auth, 'ci.run.rerun', run.id, client, { number, rerun: next });
      return next;
    });
    return this.get(grant, created);
  }

  /** Queued jobs end now; running jobs are told through their heartbeat (§4). */
  async cancel(grant: Grant, auth: AuthContext, number: number, client: ClientContext): Promise<CiRun> {
    const repo = grant.resource.repository;
    await this.prisma.$transaction(async (tx) => {
      const run = await this.locked(tx, repo.id, number);
      if (!ACTIVE.includes(run.state)) throw new ConflictException('ci_run_finished');
      // Locks the jobs against a runner's claim; re-read after the lock.
      const jobs = await tx.$queryRaw<{ id: string; state: CiState }[]>`
        SELECT id, state FROM ci_jobs WHERE run_id = ${run.id}::uuid AND state IN ('QUEUED', 'RUNNING') ORDER BY position FOR UPDATE`;
      const now = this.clock.now();
      for (const j of jobs) {
        if (j.state === 'QUEUED') await this.runner.end(tx, j.id, 'CANCELLED', null, now);
        else await tx.ciJob.update({ where: { id: j.id }, data: { cancelRequested: true } });
      }
      await this.record(tx, grant, auth, 'ci.run.cancelled', run.id, client, { number });
    });
    return this.get(grant, number);
  }

  /** The latest status per context and the combined state (§9). */
  async statuses(grant: Grant, sha: string): Promise<CommitStatuses> {
    if (!SHA.test(sha)) throw new NotFoundException('commit_not_found');
    const rows = await this.prisma.commitStatus.findMany({
      where: { repositoryId: grant.resource.repository.id, sha },
      orderBy: [{ context: 'asc' }, { createdAt: 'desc' }, { id: 'desc' }],
      distinct: ['context'],
    });
    const statuses = rows.map(commitStatus);
    return { sha, state: combineStatuses(statuses.map((s) => s.state)), statuses };
  }

  /** The combined state of each commit that has statuses (commit lists). */
  async statusBatch(grant: Grant, shas: string[]): Promise<CommitStatusBatch> {
    const rows = await this.prisma.commitStatus.findMany({
      where: { repositoryId: grant.resource.repository.id, sha: { in: shas } },
      orderBy: [{ sha: 'asc' }, { context: 'asc' }, { createdAt: 'desc' }, { id: 'desc' }],
      distinct: ['sha', 'context'],
      select: { sha: true, state: true },
    });
    const bySha = new Map<string, CommitStatusStateName[]>();
    for (const r of rows) bySha.set(r.sha, [...(bySha.get(r.sha) ?? []), r.state.toLowerCase() as CommitStatusStateName]);
    return { items: [...bySha].map(([sha, states]) => ({ sha, state: combineStatuses(states)! })) };
  }

  private async locked(tx: Db, repositoryId: string, number: number) {
    const [row] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM ci_runs WHERE repository_id = ${repositoryId}::uuid AND number = ${number} FOR UPDATE`;
    if (!row) throw new NotFoundException('ci_run_not_found');
    return tx.ciRun.findUniqueOrThrow({ where: { id: row.id }, select: { id: true, sha: true, branch: true, state: true, pullRequestId: true } });
  }

  private async hasConfig(repositoryId: string, branch: string): Promise<boolean> {
    if (!(await this.storage.exists(repositoryId))) return false;
    const gitDir = this.storage.pathFor(repositoryId);
    const oid = await this.reader.branchOid(gitDir, branch);
    if (!oid) return false;
    return (await this.reader.entryAt(gitDir, oid, CI_CONFIG_PATH))?.kind === 'blob';
  }

  private canRun(grant: Grant): boolean {
    return decide(grant.access, 'ci.run') === 'allow';
  }

  private record(
    tx: Db,
    grant: Grant,
    auth: AuthContext,
    action: 'ci.run.rerun' | 'ci.run.cancelled',
    runId: string,
    client: ClientContext,
    metadata: Record<string, number>,
  ): Promise<void> {
    const { resource } = grant;
    return this.audit.record(tx, {
      action,
      actor: auditActorOf(auth),
      target: { type: 'ci_run', id: runId },
      namespaceId: resource.namespaceId,
      repositoryId: resource.repository.id,
      client,
      metadata: { repository: resource.label, ...metadata },
    });
  }
}
