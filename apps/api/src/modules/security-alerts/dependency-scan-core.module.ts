import { Module } from '@nestjs/common';
import { DependencyScanTrigger } from './dependency-scan.trigger.js';

/**
 * The dependency scan queue's trigger (ADR-074 §4), below ref updates and
 * repository lifecycle like the code search trigger: config only.
 */
@Module({
  providers: [DependencyScanTrigger],
  exports: [DependencyScanTrigger],
})
export class DependencyScanCoreModule {}
