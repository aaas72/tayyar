import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import { MaintenanceService } from './maintenance.service.js';
import { ReconcileBusyError } from './reconcile.js';
import { RepoJobBusyError, fsckDue, maintenanceDue } from './repo-maintenance.js';

export const RECONCILE_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
/** How often the scheduler asks whether the nightly maintenance or the weekly check is due (ADR-081). */
export const REPO_JOB_TICK_MS = 30 * 60_000;

/** ADR-050 §7: weekly reconcile. ADR-081: nightly repository maintenance and weekly integrity check. Off with SCHEDULER_ENABLED=false. */
@Injectable()
export class MaintenanceJobs implements OnApplicationBootstrap {
  private readonly logger = new Logger('Maintenance');

  constructor(
    private readonly maintenance: MaintenanceService,
    private readonly registry: SchedulerRegistry,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.SCHEDULER_ENABLED) return;
    const timer = setInterval(() => void this.reconcileNow(), RECONCILE_INTERVAL_MS);
    timer.unref();
    this.registry.addInterval('reconcile', timer);
    const repoTimer = setInterval(() => void this.repoJobsTick(), REPO_JOB_TICK_MS);
    repoTimer.unref();
    this.registry.addInterval('repo-maintenance', repoTimer);
  }

  /**
   * Due times come from the recorded runs, not from this process's uptime, so
   * restarts neither skip a night nor repeat one. At most one job per tick;
   * the check waits for a later tick when the maintenance has just run.
   */
  async repoJobsTick(now = new Date()): Promise<void> {
    const hour = this.config.REPO_MAINTENANCE_HOUR_UTC;
    try {
      if (maintenanceDue(await this.maintenance.lastStarted('repo_maintenance'), now, hour)) {
        await (await this.maintenance.startRepoJob('repo_maintenance', { type: 'SYSTEM' }, null)).done;
      } else if (fsckDue(await this.maintenance.lastStarted('repo_fsck'), now, hour)) {
        await (await this.maintenance.startRepoJob('repo_fsck', { type: 'SYSTEM' }, null)).done;
      }
    } catch (error) {
      if (!(error instanceof RepoJobBusyError)) this.logger.error(`repository maintenance failed to start: ${(error as Error).name}`);
    }
  }

  async reconcileNow(): Promise<void> {
    try {
      await (await this.maintenance.startReconcile({ type: 'SYSTEM' }, null)).done;
    } catch (error) {
      if (!(error instanceof ReconcileBusyError)) this.logger.error(`weekly reconcile failed to start: ${(error as Error).name}`);
    }
  }
}
