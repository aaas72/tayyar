import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { ConflictException, Inject, Injectable, Logger, NotFoundException, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import {
  CI_LEASE_SECONDS,
  CI_LOG_MAX_BYTES,
  type CiClaimRequest,
  type CiFinishRequest,
  type CiLease,
  type CiLogRequest,
  type CiPagesResult,
  type CiStepUpdate,
  isLocale,
  type Locale,
} from '@tayyar/shared';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import { ADVISORY_LOCKS } from '../../core/locks/advisory-locks.js';
import { PrismaService, type Db } from '../../core/prisma/prisma.service.js';
import type { CiState } from '../../generated/prisma/client.js';
import { CiNotifier } from '../ci-trigger/ci-notifier.js';
import { ciContext, ciRunPath } from '../ci-trigger/ci-trigger.service.js';
import { GitRunner } from '../git/git-runner.js';
import { PagesCiService } from '../pages/pages-ci.service.js';
import { RepoStorage } from '../git/repo-storage.js';
import { cutUtf8, maskLog, maskTerms } from './ci-log.js';
import { decryptCiSecret } from './ci-secret-crypto.js';
import { duration, settleRun } from './ci-settle.js';

/** Runner and API clocks may differ a little; a job gets this long past its timeout before the platform ends it. */
const TIMEOUT_GRACE_MS = 2 * 60_000;
const SWEEP_INTERVAL_MS = 30_000;
/** A job nobody leased for this long ends with an error. */
const QUEUE_LIMIT_MS = 24 * 60 * 60_000;
/** Appended to a log cut at 4 MB, in the language of whoever triggered the run (ADR-084). */
/** Commit status and job error texts, in the language of whoever triggered the run (ADR-084/085). */
export const JOB_TEXTS = {
  tr: {
    running: 'Çalışıyor',
    success: (took: string) => `Başarılı · ${took}`,
    stepFailed: (step: string) => `"${step}" adımı başarısız`,
    failed: 'Başarısız',
    cancelled: 'İptal edildi',
    error: 'Hata',
    secrets: "CI secret'ları çözülemedi (şifreleme anahtarı). Yönetici: mfa-rekey ve anahtar ayarları.",
    timeout: 'Süre aşıldı; iş durduruldu.',
    runnerLost: 'Çalıştırıcıya ulaşılamadı; iş yarıda kaldı.',
    repoGone: 'Repo arşivlendi veya silindi.',
    noRunner: 'Bir gün içinde çalıştırıcı bulunamadı.',
  },
  en: {
    running: 'Running',
    success: (took: string) => `Successful · ${took}`,
    stepFailed: (step: string) => `Step "${step}" failed`,
    failed: 'Failed',
    cancelled: 'Cancelled',
    error: 'Error',
    secrets: 'The CI secrets could not be decrypted (encryption key). Administrator: mfa-rekey and the key settings.',
    timeout: 'Time limit reached; the job was stopped.',
    runnerLost: 'The runner stopped answering; the job did not finish.',
    repoGone: 'The repository was archived or deleted.',
    noRunner: 'No runner took the job within a day.',
  },
} satisfies Record<Locale, Record<string, string | ((v: string) => string)>>;
type JobTexts = (typeof JOB_TEXTS)['tr'];
/** A job error: the runner's own text, or one of ours worded in the run's language. */
type JobError = string | ((t: JobTexts) => string) | null;

export const TRUNCATED_NOTES: Record<Locale, string> = {
  tr: '\n[Tayyar] Log 4 MB sınırına ulaştı; devamı kaydedilmedi.\n',
  en: '\n[Tayyar] The log reached its 4 MB limit; the rest was not stored.\n',
};

const sha256 = (token: string): Uint8Array<ArrayBuffer> => new Uint8Array(createHash('sha256').update(token).digest());

type LeasedJob = { id: string; runId: string; name: string; startedAt: Date | null; timeoutMinutes: number; cancelRequested: boolean; logBytes: number; logTruncated: boolean };

/**
 * The runner's side of the internal API (ADR-060 §4-5, §8, §12): leasing
 * queued jobs with FOR UPDATE SKIP LOCKED, the commit as a `git archive`
 * tar, masked log chunks, step and job results, heartbeats that carry
 * cancellation, and a sweep that ends jobs whose runner went away.
 * Every call after the lease needs the lease token (only its SHA-256 is
 * stored); a job that is no longer leased answers 409 lease_lost.
 */
@Injectable()
export class CiRunnerService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('CI');
  /** mask terms per running job; rebuilt from the database after a restart */
  private readonly masks = new Map<string, string[]>();
  private sweeper: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly git: GitRunner,
    private readonly storage: RepoStorage,
    private readonly notifier: CiNotifier,
    private readonly pagesCi: PagesCiService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.SCHEDULER_ENABLED) return;
    this.sweeper = setInterval(() => void this.sweep().catch((e: Error) => this.logger.error(`sweep failed: ${e.name}`)), SWEEP_INTERVAL_MS);
    this.sweeper.unref();
  }

  onModuleDestroy(): void {
    if (this.sweeper) clearInterval(this.sweeper);
  }

  /** The oldest queued job, leased to this runner, or null. */
  async claim(req: CiClaimRequest): Promise<CiLease | null> {
    const now = this.clock.now();
    const { name, version, maxJobs } = req.runner;
    await this.prisma.ciRunner.upsert({ where: { name }, create: { name, version, maxJobs, lastSeenAt: now }, update: { version, maxJobs, lastSeenAt: now } });
    const token = randomBytes(32).toString('base64url');
    const leased = await this.prisma.$transaction(async (tx) => {
      const [row] = await tx.$queryRaw<{ id: string }[]>`
        SELECT j.id FROM ci_jobs j
        JOIN ci_runs r ON r.id = j.run_id
        JOIN repositories p ON p.id = r.repository_id
        WHERE j.state = 'QUEUED' AND p.deleted_at IS NULL AND NOT p.is_archived
        ORDER BY j.created_at, j.position, j.id
        LIMIT 1
        FOR UPDATE OF j SKIP LOCKED`;
      if (!row) return null;
      const job = await tx.ciJob.update({
        where: { id: row.id },
        data: { state: 'RUNNING', startedAt: now, leaseTokenHash: sha256(token), leasedUntil: this.leaseEnd(now), runnerName: name },
        include: {
          steps: { orderBy: { index: 'asc' }, select: { index: true, name: true, script: true } },
          run: {
            include: {
              repository: { include: { namespace: { select: { path: true } } } },
              pullRequest: { select: { number: true } },
              triggeredBy: { select: { locale: true } },
            },
          },
        },
      });
      const { run } = job;
      const fullName = `${run.repository.namespace.path}/${run.repository.slug}`;
      if (run.state === 'QUEUED') await tx.ciRun.update({ where: { id: run.id }, data: { state: 'RUNNING', startedAt: now } });
      await this.status(tx, run, job, 'PENDING', JOB_TEXTS[this.localeOf(run.triggeredBy?.locale ?? null)].running, fullName, now);

      let secrets: Record<string, string>;
      try {
        secrets = await this.secrets(tx, run.repositoryId);
      } catch {
        await this.end(tx, job.id, 'ERROR', (t) => t.secrets, now);
        return null;
      }
      this.masks.set(job.id, maskTerms(Object.values(secrets)));
      const env: Record<string, string> = {
        ...(job.env as Record<string, string>),
        ...secrets,
        CI: 'true',
        TAYYAR_SHA: run.sha,
        TAYYAR_REF: `refs/heads/${run.branch}`,
        TAYYAR_BRANCH: run.branch,
        TAYYAR_REPOSITORY: fullName,
        TAYYAR_RUN_NUMBER: String(run.number),
        TAYYAR_EVENT: run.event.toLowerCase(),
        TAYYAR_PR_NUMBER: run.pullRequest ? String(run.pullRequest.number) : '',
      };
      return {
        id: job.id,
        leaseToken: token,
        name: job.name,
        image: job.image,
        timeoutMinutes: job.timeoutMinutes,
        env,
        steps: job.steps,
        run: { number: run.number, repository: fullName, sha: run.sha, branch: run.branch },
        // ADR-066 §6: only when a CI-sourced site wants this commit
        pagesPath: job.pagesPath !== null && (await this.pagesCi.wanted(tx, run.repositoryId, run)) ? job.pagesPath : null,
        locale: this.localeOf(run.triggeredBy.locale),
      } satisfies CiLease;
    });
    return leased;
  }

  /** The account language of whoever triggered the run, else the installation default (ADR-084). */
  private localeOf(locale: string | null): Locale {
    return isLocale(locale) ? locale : this.config.TAYYAR_DEFAULT_LOCALE;
  }

  /** Extends the lease; tells the runner to stop when someone cancelled or the time is up. */
  async heartbeat(jobId: string, token: string): Promise<{ cancel: boolean }> {
    return this.prisma.$transaction(async (tx) => {
      const job = await this.leased(tx, jobId, token);
      const now = this.clock.now();
      await tx.ciJob.update({ where: { id: job.id }, data: { leasedUntil: this.leaseEnd(now) } });
      const overdue = job.startedAt !== null && now.getTime() > job.startedAt.getTime() + job.timeoutMinutes * 60_000;
      return { cancel: job.cancelRequested || overdue };
    });
  }

  /** The commit as a tar stream written to a temporary file; the caller streams and removes it. */
  async source(jobId: string, token: string): Promise<{ path: string; cleanup: () => Promise<void> }> {
    const job = await this.prisma.$transaction((tx) => this.leased(tx, jobId, token));
    const run = await this.prisma.ciRun.findUniqueOrThrow({ where: { id: job.runId }, select: { sha: true, repositoryId: true } });
    const path = join(this.storage.root, 'tmp', `ci-${job.id}-${randomUUID()}.tar`);
    const cleanup = () => rm(path, { force: true });
    try {
      await this.git.archive({
        gitDir: this.storage.pathFor(run.repositoryId),
        args: ['--format=tar', '--end-of-options', run.sha],
        outputPath: path,
        maxBytes: this.config.GIT_ARCHIVE_MAX_BYTES,
        timeoutMs: this.config.GIT_ARCHIVE_TIMEOUT_MS,
      });
    } catch (error) {
      await cleanup();
      throw error;
    }
    return { path, cleanup };
  }

  /**
   * ADR-066 §6: the job's Pages folder as a tar (null: not there). Only
   * while the lease holds; the build is made outside the lease lock.
   */
  async pages(jobId: string, token: string, body: Readable | null): Promise<CiPagesResult> {
    const job = await this.prisma.$transaction((tx) => this.leased(tx, jobId, token));
    const row = await this.prisma.ciJob.findUniqueOrThrow({ where: { id: job.id }, select: { pagesPath: true, run: { select: { sha: true, repositoryId: true } } } });
    if (row.pagesPath === null) {
      body?.resume();
      return { state: 'skipped', error: null };
    }
    return this.pagesCi.receive({ jobId: job.id, repositoryId: row.run.repositoryId, sha: row.run.sha, path: row.pagesPath }, body);
  }

  /** Stores a masked chunk once (seq is idempotent); past 4 MB the log is cut with a note. */
  async log(jobId: string, token: string, req: CiLogRequest): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const job = await this.leased(tx, jobId, token);
      if (job.logTruncated) return;
      let content = maskLog(req.content, await this.maskFor(tx, job));
      let truncated = false;
      const room = CI_LOG_MAX_BYTES - job.logBytes;
      if (Buffer.byteLength(content) > room) {
        const run = await tx.ciRun.findUniqueOrThrow({ where: { id: job.runId }, select: { triggeredBy: { select: { locale: true } } } });
        content = cutUtf8(content, Math.max(0, room)) + TRUNCATED_NOTES[this.localeOf(run.triggeredBy.locale)];
        truncated = true;
      }
      const { count } = await tx.ciLogChunk.createMany({ data: [{ jobId: job.id, seq: req.seq, stepIndex: req.step, content }], skipDuplicates: true });
      if (count === 0) return;
      await tx.ciJob.update({ where: { id: job.id }, data: { logBytes: { increment: Buffer.byteLength(content) }, logTruncated: truncated } });
    });
  }

  async step(jobId: string, token: string, index: number, update: CiStepUpdate): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const job = await this.leased(tx, jobId, token);
      const now = this.clock.now();
      const data =
        update.state === 'RUNNING'
          ? { state: 'RUNNING' as const, startedAt: now }
          : { state: update.state, finishedAt: now, exitCode: update.exitCode ?? null };
      const { count } = await tx.ciStep.updateMany({ where: { jobId: job.id, index }, data });
      if (count === 0) throw new NotFoundException('step_not_found');
    });
  }

  async finish(jobId: string, token: string, req: CiFinishRequest): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const job = await this.leased(tx, jobId, token);
      await this.end(tx, job.id, req.state, req.error ?? null, this.clock.now());
    });
  }

  /**
   * Ends running jobs whose runner stopped sending heartbeats or that are
   * far past their timeout, and cancels queued jobs of repositories that
   * were archived or deleted meanwhile. One API instance at a time.
   */
  async sweep(): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      const [lock] = await tx.$queryRaw<{ locked: boolean }[]>`SELECT pg_try_advisory_xact_lock(${ADVISORY_LOCKS.ciSweep}) AS locked`;
      if (!lock?.locked) return 0;
      const now = this.clock.now();
      let ended = 0;
      const lost = await tx.$queryRaw<{ id: string; overdue: boolean }[]>`
        SELECT j.id, (j.started_at + make_interval(mins => j.timeout_minutes) + ${TIMEOUT_GRACE_MS / 1000} * interval '1 second' < ${now}) AS overdue
        FROM ci_jobs j
        WHERE j.state = 'RUNNING'
          AND (j.leased_until < ${now} OR j.started_at + make_interval(mins => j.timeout_minutes) + ${TIMEOUT_GRACE_MS / 1000} * interval '1 second' < ${now})
        FOR UPDATE SKIP LOCKED`;
      for (const j of lost) {
        await this.end(tx, j.id, 'ERROR', (t) => (j.overdue ? t.timeout : t.runnerLost), now);
        ended++;
      }
      const orphans = await tx.$queryRaw<{ id: string }[]>`
        SELECT j.id FROM ci_jobs j
        JOIN ci_runs r ON r.id = j.run_id
        JOIN repositories p ON p.id = r.repository_id
        WHERE j.state = 'QUEUED' AND (p.deleted_at IS NOT NULL OR p.is_archived)
        FOR UPDATE OF j SKIP LOCKED`;
      for (const j of orphans) {
        await this.end(tx, j.id, 'CANCELLED', (t) => t.repoGone, now);
        ended++;
      }
      // No runner took it for a day (none installed or all down): say so instead of waiting forever.
      const stale = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM ci_jobs WHERE state = 'QUEUED' AND created_at < ${new Date(now.getTime() - QUEUE_LIMIT_MS)}
        ORDER BY created_at LIMIT 500 FOR UPDATE SKIP LOCKED`;
      for (const j of stale) {
        await this.end(tx, j.id, 'ERROR', (t) => t.noRunner, now);
        ended++;
      }
      return ended;
    });
  }

  /**
   * Finishes a job: unfinished steps (the running one takes the job's
   * outcome, the rest are skipped), lease cleared, the job's status, and
   * the run when it was the last job.
   */
  async end(tx: Db, jobId: string, state: Exclude<CiState, 'QUEUED' | 'RUNNING' | 'SKIPPED'>, error: JobError, now: Date): Promise<void> {
    const { run: starter } = await tx.ciJob.findUniqueOrThrow({ where: { id: jobId }, select: { run: { select: { triggeredBy: { select: { locale: true } } } } } });
    const locale = this.localeOf(starter.triggeredBy?.locale ?? null);
    const t = JOB_TEXTS[locale];
    const text = typeof error === 'function' ? error(t) : error;
    const job = await tx.ciJob.update({
      where: { id: jobId },
      data: { state, error: text?.slice(0, 500) ?? null, finishedAt: now, leaseTokenHash: null, leasedUntil: null },
      include: { run: { include: { repository: { include: { namespace: { select: { path: true } } } } } } },
    });
    this.masks.delete(jobId);
    await tx.ciStep.updateMany({ where: { jobId, state: 'RUNNING' }, data: { state: state === 'SUCCESS' ? 'SUCCESS' : state, finishedAt: now } });
    await tx.ciStep.updateMany({ where: { jobId, state: 'QUEUED' }, data: { state: 'SKIPPED' } });
    const failed = state === 'FAILURE' ? await tx.ciStep.findFirst({ where: { jobId, state: 'FAILURE' }, orderBy: { index: 'asc' }, select: { name: true } }) : null;
    const fullName = `${job.run.repository.namespace.path}/${job.run.repository.slug}`;
    const [statusState, description] =
      state === 'SUCCESS'
        ? (['SUCCESS', t.success(duration(job.startedAt, now, locale))] as const)
        : state === 'FAILURE'
          ? (['FAILURE', failed ? t.stepFailed(failed.name) : t.failed] as const)
          : state === 'CANCELLED'
            ? (['ERROR', t.cancelled] as const)
            : (['ERROR', text ?? t.error] as const);
    await this.status(tx, job.run, job, statusState, description, fullName, now);
    const final = await settleRun(tx, job.runId, now);
    if (final) await this.notifier.runFinished(tx, job.runId, final);
  }

  private async status(
    tx: Db,
    run: { repositoryId: string; sha: string; number: number },
    job: { id: string; name: string },
    state: 'PENDING' | 'SUCCESS' | 'FAILURE' | 'ERROR',
    description: string,
    fullName: string,
    now: Date,
  ): Promise<void> {
    await tx.commitStatus.create({
      data: {
        repositoryId: run.repositoryId,
        sha: run.sha,
        context: ciContext(job.name),
        state,
        description: description.slice(0, 140),
        targetUrl: ciRunPath(fullName, run.number),
        ciJobId: job.id,
        createdAt: now,
      },
    });
  }

  /** The job, locked, if `token` is its lease; 409 lease_lost otherwise (finished, swept, re-leased). */
  private async leased(tx: Db, jobId: string, token: string): Promise<LeasedJob> {
    const [row] = await tx.$queryRaw<{ lease_token_hash: Uint8Array | null; state: string }[]>`
      SELECT lease_token_hash, state FROM ci_jobs WHERE id = ${jobId}::uuid FOR UPDATE`;
    if (!row) throw new NotFoundException('job_not_found');
    const given = sha256(token);
    if (row.state !== 'RUNNING' || !row.lease_token_hash || row.lease_token_hash.length !== given.length || !timingSafeEqual(row.lease_token_hash, given)) {
      throw new ConflictException('lease_lost');
    }
    return tx.ciJob.findUniqueOrThrow({
      where: { id: jobId },
      select: { id: true, runId: true, name: true, startedAt: true, timeoutMinutes: true, cancelRequested: true, logBytes: true, logTruncated: true },
    });
  }

  private async maskFor(tx: Db, job: LeasedJob): Promise<string[]> {
    const cached = this.masks.get(job.id);
    if (cached) return cached;
    const run = await tx.ciRun.findUniqueOrThrow({ where: { id: job.runId }, select: { repositoryId: true } });
    const terms = maskTerms(Object.values(await this.secrets(tx, run.repositoryId)));
    this.masks.set(job.id, terms);
    return terms;
  }

  private async secrets(tx: Db, repositoryId: string): Promise<Record<string, string>> {
    const rows = await tx.ciSecret.findMany({ where: { repositoryId }, orderBy: { name: 'asc' } });
    return Object.fromEntries(rows.map((r) => [r.name, decryptCiSecret(this.config, r)]));
  }

  private leaseEnd(now: Date): Date {
    return new Date(now.getTime() + CI_LEASE_SECONDS * 1000);
  }
}
