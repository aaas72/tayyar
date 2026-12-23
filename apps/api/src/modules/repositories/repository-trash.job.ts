import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import { CLEANUP_INTERVAL_MS } from '../../core/scheduler/cleanup.jobs.js';
import { AuditService } from '../audit/audit.service.js';
import { RepoStorage } from '../git/repo-storage.js';
import { TRASH_RETENTION_DAYS } from './repository-lifecycle.service.js';
import { ADVISORY_LOCKS } from '../../core/locks/advisory-locks.js';

const DAY = 86_400_000;
/** Next to the Phase 2–3 cleanup keys (ADR-030). */
export const PURGE_BATCH = 100;
/** A tmp/ entry this old belongs to a creation that crashed. */
const TMP_MAX_AGE_MS = 60 * 60 * 1000;

export interface TrashJobResult {
  purged: number;
  tmpRemoved: number;
  ran: boolean;
}

/**
 * Hourly (ADR-030, ADR-039 §2): permanently deletes repositories soft-deleted
 * more than 30 days ago, directory first, then the row, with a SYSTEM audit
 * record; also clears stale tmp/ entries. One runner at a time across
 * instances (advisory lock); rows of a crashed run are retried next time,
 * since removing a missing directory is a no-op.
 */
@Injectable()
export class RepositoryTrashJob implements OnApplicationBootstrap {
  private readonly logger = new Logger('Scheduler');
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: RepoStorage,
    private readonly audit: AuditService,
    private readonly registry: SchedulerRegistry,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.SCHEDULER_ENABLED) return;
    const handle = setInterval(() => void this.run(), CLEANUP_INTERVAL_MS);
    handle.unref();
    this.registry.addInterval('repository-trash', handle);
  }

  async run(): Promise<TrashJobResult> {
    if (this.running) return { purged: 0, tmpRemoved: 0, ran: false };
    this.running = true;
    const started = performance.now();
    try {
      const now = this.clock.now();
      const cutoff = new Date(now.getTime() - TRASH_RETENTION_DAYS * DAY);
      const purged = await this.prisma.$transaction(
        async (tx) => {
          const [lock] = await tx.$queryRaw<{ locked: boolean }[]>`SELECT pg_try_advisory_xact_lock(${ADVISORY_LOCKS.repositoryTrashPurge}) AS locked`;
          if (!lock?.locked) return null;
          const rows = await tx.$queryRaw<{ id: string; namespace_id: string; label: string }[]>`
            SELECT r.id, r.namespace_id, n.path || '/' || r.slug AS label
            FROM repositories r JOIN namespaces n ON n.id = r.namespace_id
            WHERE r.deleted_at < ${cutoff}
            ORDER BY r.deleted_at
            LIMIT ${PURGE_BATCH}
            FOR UPDATE OF r SKIP LOCKED`;
          for (const row of rows) {
            await this.storage.purge(row.id);
            await tx.repository.delete({ where: { id: row.id } });
            await this.audit.record(tx, {
              action: 'repository.purged',
              actor: { type: 'SYSTEM' },
              target: { type: 'repository', id: row.id },
              namespaceId: row.namespace_id,
              repositoryId: row.id,
              metadata: { repository: row.label, retentionDays: TRASH_RETENTION_DAYS },
            });
          }
          return rows.length;
        },
        { timeout: 10 * 60_000 },
      );
      const tmpRemoved = await this.storage.cleanTmp(new Date(now.getTime() - TMP_MAX_AGE_MS));
      const ms = Math.round(performance.now() - started);
      this.logger.log(`repository_trash: purged=${purged ?? 0} tmpRemoved=${tmpRemoved} ran=${purged !== null} durationMs=${ms}`);
      return { purged: purged ?? 0, tmpRemoved, ran: purged !== null };
    } catch (error) {
      this.logger.error(`repository_trash failed: ${(error as Error).name}`);
      return { purged: 0, tmpRemoved: 0, ran: false };
    } finally {
      this.running = false;
    }
  }
}
