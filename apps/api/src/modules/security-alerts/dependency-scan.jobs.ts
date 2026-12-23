import { existsSync } from 'node:fs';
import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import { GitReader } from '../git/git-reader.js';
import { RepoStorage } from '../git/repo-storage.js';
import { DependencyAlertsService, ScanError } from './dependency-alerts.service.js';
import { DependencyScanTrigger } from './dependency-scan.trigger.js';

export const SCAN_INTERVAL_MS = 5_000;
const PASS_BUDGET_MS = 20_000;
const LEASE_SECONDS = 600;
const SWEEP_EVERY = 120; // passes: about every 10 minutes

export interface ScanPassResult {
  ready: number;
  failed: number;
}

/**
 * The dependency scan queue (ADR-074 §4), like the code search queue
 * (ADR-068 §3): one repository at a time, claimed with FOR UPDATE SKIP
 * LOCKED, scanned outside any transaction. The sweep queues repositories
 * never scanned, scanned at another commit, or failed.
 */
@Injectable()
export class DependencyScanJobs implements OnApplicationBootstrap {
  private readonly logger = new Logger('DependencyScan');
  private running = false;
  private passes = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly alerts: DependencyAlertsService,
    private readonly trigger: DependencyScanTrigger,
    private readonly reader: GitReader,
    private readonly repos: RepoStorage,
    private readonly registry: SchedulerRegistry,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.SCHEDULER_ENABLED || !this.config.DEPENDENCY_SCAN_ENABLED) return;
    const handle = setInterval(() => void this.tick(), SCAN_INTERVAL_MS);
    handle.unref();
    this.registry.addInterval('dependency-scan', handle);
  }

  private async tick(): Promise<void> {
    if (++this.passes % SWEEP_EVERY === 1) await this.sweep().catch((e: Error) => this.logger.error(`dependency sweep failed: ${e.name}`));
    await this.scanNow();
  }

  /** Works through the queue for one pass; never overlaps itself. */
  async scanNow(budgetMs = PASS_BUDGET_MS): Promise<ScanPassResult> {
    const result: ScanPassResult = { ready: 0, failed: 0 };
    if (this.running) return result;
    this.running = true;
    const started = Date.now();
    try {
      await this.prisma.$executeRaw`
        UPDATE dependency_scan_repos SET state = 'QUEUED', leased_until = NULL
        WHERE state = 'RUNNING' AND leased_until < now()`;
      while (Date.now() - started < budgetMs) {
        const [claimed] = await this.prisma.$queryRaw<{ repository_id: string }[]>`
          UPDATE dependency_scan_repos SET state = 'RUNNING', leased_until = now() + make_interval(secs => ${LEASE_SECONDS})
          WHERE repository_id IN (
            SELECT repository_id FROM dependency_scan_repos
            WHERE state = 'QUEUED'
            ORDER BY queued_at
            LIMIT 1
            FOR UPDATE SKIP LOCKED)
          RETURNING repository_id`;
        if (!claimed) break;
        result[(await this.scanOne(claimed.repository_id)) ? 'ready' : 'failed']++;
      }
      if (result.ready + result.failed > 0) this.logger.log(`scanned=${result.ready} failed=${result.failed}`);
      return result;
    } catch (error) {
      this.logger.error(`dependency scan pass failed: ${(error as Error).name}`);
      return result;
    } finally {
      this.running = false;
    }
  }

  private async scanOne(repositoryId: string): Promise<boolean> {
    try {
      const outcome = await this.alerts.scan(repositoryId);
      if (outcome.kind === 'removed') {
        await this.prisma.dependencyScanRepo.deleteMany({ where: { repositoryId } });
        return true;
      }
      // READY only if nobody queued it again meanwhile
      await this.prisma.dependencyScanRepo.updateMany({ where: { repositoryId, state: 'RUNNING' }, data: { state: 'READY', leasedUntil: null } });
      return true;
    } catch (error) {
      this.logger.error(`dependency scan of ${repositoryId} failed: ${(error as Error).name}`);
      // a code the web words (ADR-084)
      const message = error instanceof ScanError ? error.message : 'scan_unexpected';
      await this.prisma.dependencyScanRepo.updateMany({ where: { repositoryId, state: 'RUNNING' }, data: { state: 'FAILED', error: message.slice(0, 500), leasedUntil: null } });
      return false;
    }
  }

  /** Queues what is out of date or failed; drops package lists of deleted repositories. Returns how many were queued. */
  async sweep(): Promise<number> {
    const gone = { repository: { OR: [{ deletedAt: { not: null } }, { namespace: { project: { deletedAt: { not: null } } } }] } };
    await this.prisma.repositoryDependency.deleteMany({ where: gone });
    await this.prisma.dependencyScanRepo.deleteMany({ where: gone });
    const repos = await this.prisma.repository.findMany({
      where: { deletedAt: null, OR: [{ namespace: { projectId: null } }, { namespace: { project: { deletedAt: null } } }] },
      select: { id: true, defaultBranch: true, dependencyScan: { select: { state: true, commitSha: true } } },
    });
    let queued = 0;
    for (const repo of repos) {
      const state = repo.dependencyScan;
      let stale = !state || state.state === 'FAILED';
      if (state?.state === 'READY') {
        const gitDir = this.repos.pathFor(repo.id);
        if (!existsSync(gitDir)) continue;
        stale = state.commitSha !== (await this.reader.branchOid(gitDir, repo.defaultBranch));
      }
      if (!stale) continue;
      await this.trigger.enqueue(this.prisma, repo.id);
      queued++;
    }
    if (queued > 0) this.logger.log(`sweep queued=${queued}`);
    return queued;
  }
}
