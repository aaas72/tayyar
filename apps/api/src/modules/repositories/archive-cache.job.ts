import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import { CLEANUP_INTERVAL_MS } from '../../core/scheduler/cleanup.jobs.js';
import { ARCHIVE_TTL_MS, ArchiveService } from './archive.service.js';

/**
 * Hourly (ADR-030, ADR-044 §8): removes cached archives older than an hour,
 * leftovers of interrupted builds included. Files only, on the shared
 * volume; instances running it at the same time do no harm.
 */
@Injectable()
export class ArchiveCacheJob implements OnApplicationBootstrap {
  private readonly logger = new Logger('Scheduler');

  constructor(
    private readonly archives: ArchiveService,
    private readonly registry: SchedulerRegistry,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.SCHEDULER_ENABLED) return;
    const handle = setInterval(() => void this.run(), CLEANUP_INTERVAL_MS);
    handle.unref();
    this.registry.addInterval('archive-cache', handle);
  }

  async run(now = new Date()): Promise<number> {
    try {
      const removed = await this.archives.clean(new Date(now.getTime() - ARCHIVE_TTL_MS));
      this.logger.log(`archive_cache: removed=${removed}`);
      return removed;
    } catch (error) {
      this.logger.error(`archive_cache failed: ${(error as Error).name}`);
      return 0;
    }
  }
}
