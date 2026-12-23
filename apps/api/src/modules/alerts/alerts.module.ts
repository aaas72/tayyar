import { Module } from '@nestjs/common';
import { AlertsController } from './alerts.controller.js';
import { AlertsJobs } from './alerts.jobs.js';
import { AlertsService } from './alerts.service.js';

/** Built-in alerts (Phase 10, ADR-056 §7). */
@Module({
  controllers: [AlertsController],
  providers: [AlertsService, AlertsJobs],
  exports: [AlertsService],
})
export class AlertsModule {}
