import { Injectable, Logger } from '@nestjs/common';
import type { MaintenanceRun, MaintenanceRunQuery } from '@tayyar/shared';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import type { AuditActor } from '../audit/audit.service.js';
import { GitRunner } from '../git/git-runner.js';
import { RepoStorage } from '../git/repo-storage.js';
import { finishReconcileRun, startReconcileRun } from './reconcile.js';
import { finishRepoJob, startRepoJob, type RepoJobKind } from './repo-maintenance.js';

/** Reconcile from the API (admin panel, weekly job) and the run history (ADR-050 §7, §9). */
@Injectable()
export class MaintenanceService {
  private readonly logger = new Logger('Maintenance');

  constructor(
    private readonly prisma: PrismaService,
    private readonly runner: GitRunner,
    private readonly storage: RepoStorage,
  ) {}

  /** Starts a reconcile and returns its run id at once; the work continues in the background. */
  async startReconcile(actor: AuditActor, triggeredById: string | null): Promise<{ runId: string; done: Promise<void> }> {
    const runId = await startReconcileRun(this.prisma, actor, triggeredById);
    const done = finishReconcileRun({ prisma: this.prisma, runner: this.runner, storage: this.storage }, runId).then(
      (report) => {
        if (!report.clean) this.logger.warn(`reconcile ${runId} found differences`);
      },
      (error: Error) => this.logger.error(`reconcile ${runId} failed: ${error.name}`),
    );
    return { runId, done };
  }

  /**
   * Starts the repository maintenance (gc) or the integrity check (fsck) and
   * returns its run id at once (ADR-081). Started by hand, the check covers
   * every repository instead of this week's sample.
   */
  async startRepoJob(kind: RepoJobKind, actor: AuditActor, triggeredById: string | null): Promise<{ runId: string; done: Promise<void> }> {
    const runId = await startRepoJob(this.prisma, kind, actor, triggeredById);
    const done = finishRepoJob({ prisma: this.prisma, runner: this.runner, storage: this.storage }, kind, runId, { all: triggeredById !== null }).then(
      (summary) => {
        const bad = 'corrupt' in summary ? summary.corrupt + summary.errors : summary.failed;
        if (bad > 0) this.logger.warn(`${kind} ${runId}: ${bad} repositories with problems`);
      },
      (error: Error) => this.logger.error(`${kind} ${runId} failed: ${error.name}`),
    );
    return { runId, done };
  }

  /** When the newest run of a kind started (the scheduler's "is it due"). */
  async lastStarted(kind: RepoJobKind): Promise<Date | null> {
    const row = await this.prisma.maintenanceRun.findFirst({ where: { kind }, orderBy: { startedAt: 'desc' }, select: { startedAt: true } });
    return row?.startedAt ?? null;
  }

  async runs(q: MaintenanceRunQuery): Promise<MaintenanceRun[]> {
    const rows = await this.prisma.maintenanceRun.findMany({
      where: q.kind ? { kind: q.kind } : {},
      orderBy: { startedAt: 'desc' },
      take: q.limit,
      include: { triggeredBy: { select: { username: true } } },
    });
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind as MaintenanceRun['kind'],
      status: r.status as MaintenanceRun['status'],
      startedAt: r.startedAt.toISOString(),
      finishedAt: r.finishedAt?.toISOString() ?? null,
      triggeredBy: r.triggeredBy?.username ?? null,
      summary: (r.summary ?? {}) as Record<string, unknown>,
    }));
  }
}
