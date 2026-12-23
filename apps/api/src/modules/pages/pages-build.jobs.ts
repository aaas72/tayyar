import { existsSync } from 'node:fs';
import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import { serverText } from '../../core/i18n/server-text.js';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { RepoStorage } from '../git/repo-storage.js';
import { PagesBuilder, type BuildOutcome } from './pages-builder.js';
import { PagesDeployService } from './pages-deploy.service.js';
import { PagesStorage } from './pages-storage.js';

export const BUILD_INTERVAL_MS = 5_000;
export const BUILD_BATCH = 2;
/** A build a crashed worker held goes back to the queue after this long. */
const LEASE_SECONDS = 600;
const SWEEP_EVERY = 120; // passes: about every 10 minutes

export interface BuildPassResult {
  ready: number;
  failed: number;
}

/**
 * Builds queued branch-source sites (ADR-066 §6; CI builds arrive ready from
 * the runner). Every 5 s, two at a time, claimed with FOR UPDATE SKIP
 * LOCKED; the work runs outside any transaction. Also sweeps files of
 * expired, failed and removed builds from disk.
 */
@Injectable()
export class PagesBuildJobs implements OnApplicationBootstrap {
  private readonly logger = new Logger('PagesBuild');
  private running = false;
  private passes = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly builder: PagesBuilder,
    private readonly deploy: PagesDeployService,
    private readonly storage: PagesStorage,
    private readonly repos: RepoStorage,
    private readonly registry: SchedulerRegistry,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.SCHEDULER_ENABLED || !this.config.PAGES_DOMAIN) return;
    const handle = setInterval(() => void this.tick(), BUILD_INTERVAL_MS);
    handle.unref();
    this.registry.addInterval('pages-build', handle);
  }

  private async tick(): Promise<void> {
    await this.buildNow();
    if (++this.passes % SWEEP_EVERY === 1) await this.sweep();
  }

  /** One pass over the queue; never overlaps itself. */
  async buildNow(): Promise<BuildPassResult> {
    const result: BuildPassResult = { ready: 0, failed: 0 };
    if (this.running) return result;
    this.running = true;
    try {
      await this.prisma.$executeRaw`
        UPDATE pages_builds SET state = 'QUEUED', started_at = NULL, leased_until = NULL
        WHERE state = 'RUNNING' AND source = 'BRANCH' AND leased_until < now()`;
      const claimed = await this.prisma.$queryRaw<{ id: string }[]>`
        UPDATE pages_builds SET state = 'RUNNING', started_at = now(), leased_until = now() + make_interval(secs => ${LEASE_SECONDS})
        WHERE id IN (
          SELECT id FROM pages_builds
          WHERE state = 'QUEUED' AND source = 'BRANCH'
            AND site_id IN (SELECT id FROM pages_sites WHERE suspended_at IS NULL)
          ORDER BY created_at
          LIMIT ${BUILD_BATCH}
          FOR UPDATE SKIP LOCKED)
        RETURNING id`;
      for (const { id } of claimed) result[(await this.buildOne(id)) ? 'ready' : 'failed']++;
      if (claimed.length > 0) this.logger.log(`ready=${result.ready} failed=${result.failed}`);
      return result;
    } catch (error) {
      this.logger.error(`pages build pass failed: ${(error as Error).name}`);
      return result;
    } finally {
      this.running = false;
    }
  }

  private async buildOne(id: string): Promise<boolean> {
    const build = await this.prisma.pagesBuild.findUniqueOrThrow({
      where: { id },
      include: { site: { select: { id: true, repositoryId: true, repository: { select: { deletedAt: true } } } } },
    });
    let outcome: BuildOutcome;
    if (build.site.repository.deletedAt) outcome = { ok: false as const, error: serverText('pages_repo_deleted') };
    else {
      try {
        outcome = await this.builder.fromBranch(this.repos.pathFor(build.site.repositoryId), { siteId: build.siteId, buildId: build.id }, build.sha, build.folder);
      } catch (error) {
        this.logger.error(`pages build ${id} failed: ${(error as Error).name}`);
        outcome = { ok: false as const, error: serverText('pages_unexpected') };
      }
    }
    const now = this.clock.now();
    // only if the build is still ours (a settings change may have reset it)
    await this.deploy.finish(
      id,
      outcome.ok
        ? { state: 'READY', files: outcome.files, bytes: BigInt(outcome.bytes), error: null, errorParams: Prisma.DbNull, finishedAt: now, leasedUntil: null }
        : { state: 'FAILED', error: outcome.error.code, errorParams: outcome.error.params ?? Prisma.DbNull, finishedAt: now, leasedUntil: null },
      outcome.ok,
    );
    return outcome.ok;
  }

  /**
   * Builds are not in the backup (ADR-066 §6): after a restore the database
   * lists ready builds whose files are gone. Branch builds are made again
   * (same row, so the live pointer stays); CI builds wait for CI to run
   * again.
   */
  async repairMissing(): Promise<{ requeued: number; expired: number }> {
    const ready = await this.prisma.pagesBuild.findMany({ where: { state: 'READY' }, select: { id: true, siteId: true, source: true, site: { select: { repositoryId: true } } } });
    // only sites whose repository is on this disk: without it nothing can be rebuilt anyway
    const gone = ready.filter((b) => !existsSync(this.storage.buildDir(b.siteId, b.id)) && existsSync(this.repos.pathFor(b.site.repositoryId)));
    const branch = gone.filter((b) => b.source === 'BRANCH').map((b) => b.id);
    const ci = gone.filter((b) => b.source === 'CI').map((b) => b.id);
    const now = this.clock.now();
    const requeued = branch.length
      ? (await this.prisma.pagesBuild.updateMany({
          where: { id: { in: branch }, state: 'READY' },
          data: { state: 'QUEUED', files: null, bytes: null, error: null, errorParams: Prisma.DbNull, startedAt: null, finishedAt: null, leasedUntil: null },
        })).count
      : 0;
    const expired = ci.length
      ? (await this.prisma.pagesBuild.updateMany({
          where: { id: { in: ci }, state: 'READY' },
          data: { state: 'EXPIRED', error: 'pages_files_gone', errorParams: Prisma.DbNull, finishedAt: now },
        })).count
      : 0;
    if (ci.length) {
      await this.prisma.pagesSite.updateMany({ where: { liveBuildId: { in: ci } }, data: { liveBuildId: null } });
      await this.prisma.pagesPreview.updateMany({ where: { buildId: { in: ci } }, data: { buildId: null } });
    }
    if (requeued + expired > 0) this.logger.warn(`builds without files: requeued=${requeued} expired=${expired}`);
    return { requeued, expired };
  }

  /**
   * Previews of pull requests that are no longer open go; builds nobody
   * needs expire (PagesDeployService.trim); then the files of every build
   * that is not READY (or no longer exists) leave the disk.
   */
  async sweep(): Promise<number> {
    try {
      await this.prisma.$executeRaw`
        DELETE FROM pages_previews p USING pull_requests pr WHERE pr.id = p.pull_request_id AND pr.state <> 'OPEN'`;
      const sites = await this.prisma.pagesSite.findMany({ select: { id: true } });
      for (const site of sites) await this.prisma.$transaction((tx) => this.deploy.trim(tx, site.id));
      await this.repairMissing();
      const ready = await this.prisma.pagesBuild.findMany({ where: { state: { in: ['READY', 'RUNNING'] } }, select: { id: true, siteId: true } });
      const removed = await this.storage.sweep(new Set(ready.map((b) => `${b.siteId}/${b.id}`)), this.clock.now().getTime());
      if (removed > 0) this.logger.log(`swept=${removed}`);
      return removed;
    } catch (error) {
      this.logger.error(`pages sweep failed: ${(error as Error).name}`);
      return 0;
    }
  }
}
