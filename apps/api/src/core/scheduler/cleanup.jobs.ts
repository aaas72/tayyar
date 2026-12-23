import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CLOCK, type Clock } from '../clock/clock.js';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/env.js';
import { PrismaService, type Db } from '../prisma/prisma.service.js';
import { CI_LOG_RETENTION_DAYS, CI_RUN_RETENTION_DAYS } from '@tayyar/shared';
import { ADVISORY_LOCKS } from '../locks/advisory-locks.js';

const DAY = 86_400_000;

/** DATABASE_DESIGN §7. */
export const RETENTION = {
  sessionsDays: 30,
  resetTokensDays: 7,
  /** only dedupes admin.repository.accessed per day (DATABASE_DESIGN §6b) */
  adminAccessMarksDays: 2,
  /** read notifications (ADR-042 §11); unread ones stay */
  readNotificationsDays: 180,
  /** sent or failed e-mails (ADR-048 §3); pending ones stay */
  emailOutboxDays: 30,
  /** CI runs with their jobs, steps and logs (ADR-060 §12); commit statuses stay */
  ciRunsDays: CI_RUN_RETENTION_DAYS,
  /** CI log chunks (ADR-060 §12); the run and its results stay */
  ciLogsDays: CI_LOG_RETENTION_DAYS,
} as const;

export const CLEANUP_INTERVAL_MS = 60 * 60 * 1000;
export const BATCH_SIZE = 1_000;
/** A run stops after this many batches; the next run continues. */
export const MAX_BATCHES_PER_RUN = 50;

/**
 * Fixed advisory lock keys, one per job (ADR-030). Transaction-scoped
 * (pg_try_advisory_xact_lock): with a connection pool a session-level lock
 * could be taken and released on different connections.
 */
const LOCK_KEYS = {
  sessions: ADVISORY_LOCKS.cleanupSessions,
  resetTokens: ADVISORY_LOCKS.cleanupResetTokens,
  adminAccessMarks: ADVISORY_LOCKS.cleanupAdminAccessMarks,
  notifications: ADVISORY_LOCKS.cleanupNotifications,
  emailOutbox: ADVISORY_LOCKS.cleanupEmailOutbox,
  ciRuns: ADVISORY_LOCKS.cleanupCiRuns,
  ciLogs: ADVISORY_LOCKS.cleanupCiLogs,
  pagesLogins: ADVISORY_LOCKS.cleanupPagesLogins,
} as const;
/** CI rows are bigger (64 KB log chunks; a run cascades to its jobs): smaller batches. */
const CI_BATCH_SIZE = 200;

export interface JobResult {
  job: string;
  deleted: number;
  batches: number;
  /** false if another runner held the lock. */
  ran: boolean;
}

/**
 * ADR-030, Phase 2: simple periodic cleanup in the API process. Jobs are
 * fixed in code, run on an interval, delete in bounded batches, log only
 * counts and durations, and are off with SCHEDULER_ENABLED=false.
 */
@Injectable()
export class CleanupJobs implements OnApplicationBootstrap {
  private readonly logger = new Logger('Scheduler');
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: SchedulerRegistry,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.SCHEDULER_ENABLED) {
      this.logger.log('disabled (SCHEDULER_ENABLED=false)');
      return;
    }
    const handle = setInterval(() => void this.runAll(), CLEANUP_INTERVAL_MS);
    handle.unref();
    this.registry.addInterval('cleanup', handle);
  }

  /** Runs every job once; a run never overlaps the previous one. */
  async runAll(): Promise<JobResult[]> {
    if (this.running) return [];
    this.running = true;
    try {
      return [await this.cleanupSessions(), await this.cleanupResetTokens(), await this.cleanupAdminAccessMarks(), await this.cleanupNotifications(), await this.cleanupEmailOutbox(), await this.cleanupCiLogs(), await this.cleanupCiRuns(), await this.cleanupPagesLogins()];
    } catch (error) {
      this.logger.error(`cleanup failed: ${(error as Error).name}`);
      return [];
    } finally {
      this.running = false;
    }
  }

  /** Sessions revoked or idle-expired more than 30 days ago (idle <= absolute). */
  cleanupSessions(): Promise<JobResult> {
    const cutoff = new Date(this.clock.now().getTime() - RETENTION.sessionsDays * DAY);
    return this.inBatches('sessions', LOCK_KEYS.sessions, (tx) =>
      tx.$executeRaw`
        DELETE FROM sessions WHERE id IN (
          SELECT id FROM sessions
          WHERE revoked_at < ${cutoff} OR idle_expires_at < ${cutoff}
          LIMIT ${BATCH_SIZE})`,
    );
  }

  /** Reset/activation tokens used, revoked or expired more than 7 days ago. */
  cleanupResetTokens(): Promise<JobResult> {
    const cutoff = new Date(this.clock.now().getTime() - RETENTION.resetTokensDays * DAY);
    return this.inBatches('reset_tokens', LOCK_KEYS.resetTokens, (tx) =>
      tx.$executeRaw`
        DELETE FROM password_reset_tokens WHERE id IN (
          SELECT id FROM password_reset_tokens
          WHERE used_at < ${cutoff} OR revoked_at < ${cutoff} OR expires_at < ${cutoff}
          LIMIT ${BATCH_SIZE})`,
    );
  }

  /** Admin access marks older than 2 days (the table has no id; batches go by ctid). */
  cleanupAdminAccessMarks(): Promise<JobResult> {
    const cutoff = new Date(this.clock.now().getTime() - RETENTION.adminAccessMarksDays * DAY);
    const day = new Date(Date.UTC(cutoff.getUTCFullYear(), cutoff.getUTCMonth(), cutoff.getUTCDate()));
    return this.inBatches('admin_access_marks', LOCK_KEYS.adminAccessMarks, (tx) =>
      tx.$executeRaw`
        DELETE FROM admin_access_marks WHERE ctid IN (
          SELECT ctid FROM admin_access_marks WHERE day < ${day}::date LIMIT ${BATCH_SIZE})`,
    );
  }

  /** Notifications read more than 180 days ago. */
  cleanupNotifications(): Promise<JobResult> {
    const cutoff = new Date(this.clock.now().getTime() - RETENTION.readNotificationsDays * DAY);
    return this.inBatches('notifications', LOCK_KEYS.notifications, (tx) =>
      tx.$executeRaw`
        DELETE FROM notifications WHERE id IN (
          SELECT id FROM notifications WHERE read_at < ${cutoff} LIMIT ${BATCH_SIZE})`,
    );
  }

  /** Sent or failed e-mails older than 30 days (their bodies are already gone). */
  cleanupEmailOutbox(): Promise<JobResult> {
    const cutoff = new Date(this.clock.now().getTime() - RETENTION.emailOutboxDays * DAY);
    return this.inBatches('email_outbox', LOCK_KEYS.emailOutbox, (tx) =>
      tx.$executeRaw`
        DELETE FROM email_outbox WHERE id IN (
          SELECT id FROM email_outbox WHERE status <> 'PENDING' AND created_at < ${cutoff} LIMIT ${BATCH_SIZE})`,
    );
  }

  /** CI log chunks older than 30 days (a job runs at most 60 minutes, so its log is complete). */
  cleanupCiLogs(): Promise<JobResult> {
    const cutoff = new Date(this.clock.now().getTime() - RETENTION.ciLogsDays * DAY);
    return this.inBatches(
      'ci_log_chunks',
      LOCK_KEYS.ciLogs,
      (tx) =>
        tx.$executeRaw`
        DELETE FROM ci_log_chunks WHERE (job_id, seq) IN (
          SELECT job_id, seq FROM ci_log_chunks WHERE created_at < ${cutoff} LIMIT ${CI_BATCH_SIZE})`,
      CI_BATCH_SIZE,
    );
  }

  /** Finished CI runs created more than 90 days ago, with their jobs, steps, logs and notifications (cascade). */
  cleanupCiRuns(): Promise<JobResult> {
    const cutoff = new Date(this.clock.now().getTime() - RETENTION.ciRunsDays * DAY);
    return this.inBatches(
      'ci_runs',
      LOCK_KEYS.ciRuns,
      (tx) =>
        tx.$executeRaw`
        DELETE FROM ci_runs WHERE id IN (
          SELECT id FROM ci_runs WHERE created_at < ${cutoff} AND finished_at IS NOT NULL LIMIT ${CI_BATCH_SIZE})`,
      CI_BATCH_SIZE,
    );
  }

  /** Pages login codes (60 s) and site logins (<= 12 h) once they have ended (ADR-066 §4); nothing to keep. */
  cleanupPagesLogins(): Promise<JobResult> {
    const now = this.clock.now();
    return this.inBatches('pages_logins', LOCK_KEYS.pagesLogins, async (tx) => {
      const codes = await tx.$executeRaw`
        DELETE FROM pages_auth_codes WHERE id IN (SELECT id FROM pages_auth_codes WHERE expires_at < ${now} LIMIT ${BATCH_SIZE})`;
      const sessions = await tx.$executeRaw`
        DELETE FROM pages_sessions WHERE id IN (SELECT id FROM pages_sessions WHERE expires_at < ${now} LIMIT ${BATCH_SIZE})`;
      return codes + sessions;
    });
  }

  /** One transaction per batch, each holding the job's advisory lock. */
  private async inBatches(
    job: string,
    lockKey: number,
    deleteBatch: (tx: Db) => Promise<number>,
    batchSize = BATCH_SIZE,
  ): Promise<JobResult> {
    const started = performance.now();
    let deleted = 0;
    let batches = 0;
    let ran = true;
    while (batches < MAX_BATCHES_PER_RUN) {
      const count = await this.prisma.$transaction(async (tx) => {
        const [lock] = await tx.$queryRaw<{ locked: boolean }[]>`SELECT pg_try_advisory_xact_lock(${lockKey}) AS locked`;
        if (!lock?.locked) return null;
        return deleteBatch(tx);
      });
      if (count === null) {
        ran = false;
        break;
      }
      batches++;
      deleted += count;
      if (count < batchSize) break;
    }
    const ms = Math.round(performance.now() - started);
    this.logger.log(`${job}: deleted=${deleted} batches=${batches} ran=${ran} durationMs=${ms}`);
    return { job, deleted, batches, ran };
  }
}
