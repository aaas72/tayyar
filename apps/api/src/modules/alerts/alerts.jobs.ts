import { Injectable, Logger, Inject, type OnApplicationBootstrap } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import { ALERT_EVALUATE_INTERVAL_MS } from './alerts.js';

const FIRST_EVALUATION_MS = 60_000;
import { AlertsService } from './alerts.service.js';

/** ADR-056 §7: evaluate the alert conditions every 15 minutes; off with SCHEDULER_ENABLED=false. */
@Injectable()
export class AlertsJobs implements OnApplicationBootstrap {
  private readonly logger = new Logger('Alerts');
  private running = false;

  constructor(
    private readonly alerts: AlertsService,
    private readonly registry: SchedulerRegistry,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.SCHEDULER_ENABLED) return;
    const timer = setInterval(() => void this.evaluateNow(), ALERT_EVALUATE_INTERVAL_MS);
    timer.unref();
    this.registry.addInterval('alerts', timer);
    // A restart should not hide a problem for 15 minutes.
    const first = setTimeout(() => void this.evaluateNow(), FIRST_EVALUATION_MS);
    first.unref();
    this.registry.addTimeout('alerts-first', first);
  }

  async evaluateNow(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.alerts.evaluate();
    } catch (error) {
      this.logger.error(`alert evaluation failed: ${(error as Error).name}`);
    } finally {
      this.running = false;
    }
  }
}
