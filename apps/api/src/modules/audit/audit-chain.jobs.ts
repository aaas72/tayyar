import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import { AuditChainService } from './audit-chain.service.js';

export const SEAL_INTERVAL_MS = 5 * 60 * 1000;
export const VERIFY_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** ADR-049 §4: seal every 5 minutes, verify once a day; off with SCHEDULER_ENABLED=false. */
@Injectable()
export class AuditChainJobs implements OnApplicationBootstrap {
  private readonly logger = new Logger('AuditChain');
  private sealing = false;
  private verifying = false;

  constructor(
    private readonly chain: AuditChainService,
    private readonly registry: SchedulerRegistry,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.SCHEDULER_ENABLED) return;
    const seal = setInterval(() => void this.sealNow(), SEAL_INTERVAL_MS);
    seal.unref();
    this.registry.addInterval('audit-seal', seal);
    const verify = setInterval(() => void this.verifyNow(), VERIFY_INTERVAL_MS);
    verify.unref();
    this.registry.addInterval('audit-verify', verify);
  }

  async sealNow(): Promise<void> {
    if (this.sealing) return;
    this.sealing = true;
    try {
      const { sealed } = await this.chain.seal();
      if (sealed > 0) this.logger.log(`sealed ${sealed} audit records`);
    } catch (error) {
      this.logger.error(`audit sealing failed: ${(error as Error).name}`);
    } finally {
      this.sealing = false;
    }
  }

  async verifyNow(): Promise<void> {
    if (this.verifying) return;
    this.verifying = true;
    try {
      await this.chain.verify({ type: 'SYSTEM' });
    } catch (error) {
      this.logger.error(`audit verification failed to run: ${(error as Error).name}`);
    } finally {
      this.verifying = false;
    }
  }
}
