import { Module } from '@nestjs/common';
import { GitModule } from '../git/git.module.js';
import { AdminMaintenanceController } from './admin-maintenance.controller.js';
import { MaintenanceJobs } from './maintenance.jobs.js';
import { MaintenanceService } from './maintenance.service.js';

@Module({
  imports: [GitModule],
  controllers: [AdminMaintenanceController],
  providers: [MaintenanceService, MaintenanceJobs],
  exports: [MaintenanceService],
})
export class MaintenanceModule {}
