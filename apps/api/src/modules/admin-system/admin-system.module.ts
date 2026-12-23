import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { GitModule } from '../git/git.module.js';
import { MaintenanceModule } from '../maintenance/maintenance.module.js';
import { AdminSystemController } from './admin-system.controller.js';
import { AdminSystemService } from './admin-system.service.js';

@Module({
  imports: [GitModule, AuditModule, MaintenanceModule],
  controllers: [AdminSystemController],
  providers: [AdminSystemService],
})
export class AdminSystemModule {}
