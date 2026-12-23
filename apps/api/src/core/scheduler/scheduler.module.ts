import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { CleanupJobs } from './cleanup.jobs.js';

/** ADR-030: in-process periodic jobs; intervals are cleared on shutdown. */
@Module({
  imports: [ScheduleModule.forRoot()],
  providers: [CleanupJobs],
  exports: [CleanupJobs],
})
export class SchedulerModule {}
