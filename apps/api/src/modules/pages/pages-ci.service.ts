import { Inject, Injectable, Logger } from '@nestjs/common';
import type { CiPagesResult } from '@tayyar/shared';
import { createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import { localeOr, serverText, type ServerText } from '../../core/i18n/server-text.js';
import { PrismaService, type Db } from '../../core/prisma/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { BodyTooLargeError, byteLimit } from '../git-transport/byte-limit.js';
import { PagesBuilder } from './pages-builder.js';
import { PagesDeployService } from './pages-deploy.service.js';
import { PagesStorage } from './pages-storage.js';
import { pagesErrorText } from './pages-texts.js';

const mb = (bytes: number) => `${Math.round(bytes / (1024 * 1024))} MB`;

export interface CiPagesJob {
  jobId: string;
  repositoryId: string;
  sha: string;
  /** the job's `pages.path` (for messages) */
  path: string;
}

/**
 * CI as a Pages source (ADR-066 §6): which jobs are asked for their output,
 * and what happens to the tar the runner sends. Builds of a commit are
 * shared: the head of the source branch goes live, open pull requests with
 * that head get it as their preview (PagesDeployService.finish).
 */
@Injectable()
export class PagesCiService {
  private readonly logger = new Logger('PagesCi');

  constructor(
    private readonly prisma: PrismaService,
    private readonly builder: PagesBuilder,
    private readonly deploy: PagesDeployService,
    private readonly storage: PagesStorage,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /**
   * At lease time: a CI-sourced site that is running, and no ready build of
   * the commit. A run on the source branch may go live; with previews on,
   * runs of other branches are asked too: CI runs a commit once, so the
   * run of a branch pushed before its pull request is opened is the only
   * one that can fill the preview. Unpublished builds expire after a day.
   */
  async wanted(tx: Db, repositoryId: string, run: { sha: string; branch: string }): Promise<boolean> {
    if (!this.config.PAGES_DOMAIN) return false;
    const site = await tx.pagesSite.findUnique({ where: { repositoryId }, select: { id: true, source: true, branch: true, suspendedAt: true, previewsEnabled: true } });
    if (!site || site.source !== 'CI' || site.suspendedAt) return false;
    if (run.branch !== site.branch && !site.previewsEnabled) return false;
    const ready = await tx.pagesBuild.findFirst({ where: { siteId: site.id, sha: run.sha, source: 'CI', folder: '', state: 'READY' }, select: { id: true } });
    return !ready;
  }

  /** The runner's upload; `body` null: the folder was not there after the job. */
  async receive(job: CiPagesJob, body: Readable | null): Promise<CiPagesResult> {
    const site = await this.prisma.pagesSite.findUnique({ where: { repositoryId: job.repositoryId }, select: { id: true, source: true, suspendedAt: true } });
    if (!this.config.PAGES_DOMAIN || !site || site.source !== 'CI' || site.suspendedAt) {
      body?.resume();
      return { state: 'skipped', error: null };
    }
    const key = { siteId_sha_source_folder: { siteId: site.id, sha: job.sha, source: 'CI' as const, folder: '' } };
    const now = this.clock.now();
    const existing = await this.prisma.pagesBuild.findUnique({ where: key, select: { state: true } });
    if (existing?.state === 'READY') {
      body?.resume();
      return { state: 'skipped', error: null };
    }
    const build = await this.prisma.pagesBuild.upsert({
      where: key,
      create: { siteId: site.id, sha: job.sha, source: 'CI', folder: '', state: 'RUNNING', startedAt: now, ciJobId: job.jobId },
      update: { state: 'RUNNING', error: null, errorParams: Prisma.DbNull, files: null, bytes: null, startedAt: now, finishedAt: null, leasedUntil: null, ciJobId: job.jobId },
    });

    let outcome: { ok: true; files: number; bytes: number } | { ok: false; error: ServerText };
    if (!body) outcome = { ok: false, error: serverText('pages_ci_folder_missing', { folder: job.path || '/' }) };
    else {
      const tar = this.storage.tmpPath('.tar');
      try {
        await pipeline(body, byteLimit(this.builder.maxTarBytes), createWriteStream(tar, { flags: 'wx' }));
        outcome = await this.builder.fromTar(tar, { siteId: site.id, buildId: build.id });
      } catch (error) {
        if (error instanceof BodyTooLargeError) outcome = { ok: false, error: serverText('pages_site_too_large', { max: mb(this.config.PAGES_MAX_SITE_BYTES) }) };
        else {
          this.logger.error(`pages upload of job ${job.jobId} failed: ${(error as Error).name}`);
          outcome = { ok: false, error: serverText('pages_upload_interrupted') };
        }
      } finally {
        await rm(tar, { force: true });
      }
    }

    await this.deploy.finish(
      build.id,
      outcome.ok
        ? { state: 'READY', files: outcome.files, bytes: BigInt(outcome.bytes), error: null, errorParams: Prisma.DbNull, finishedAt: this.clock.now() }
        : { state: 'FAILED', error: outcome.error.code, errorParams: outcome.error.params ?? Prisma.DbNull, finishedAt: this.clock.now() },
      outcome.ok,
    );
    // the runner writes this into the job's log: worded for the person who started the run
    return outcome.ok ? { state: 'ready', error: null } : { state: 'failed', error: pagesErrorText(outcome.error, await this.localeOf(job.jobId)).slice(0, 500) };
  }

  private async localeOf(jobId: string) {
    const job = await this.prisma.ciJob.findUnique({ where: { id: jobId }, select: { run: { select: { triggeredBy: { select: { locale: true } } } } } });
    return localeOr(job?.run.triggeredBy.locale, this.config.TAYYAR_DEFAULT_LOCALE);
  }
}
