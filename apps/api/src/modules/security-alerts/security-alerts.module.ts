import { Module } from '@nestjs/common';
import { GitModule } from '../git/git.module.js';
import { NotificationWriterModule } from '../notifications/notification-writer.module.js';
import { RbacModule } from '../rbac/rbac.module.js';
import { RepositoriesModule } from '../repositories/repositories.module.js';
import { AdvisoryImporter } from './advisory-importer.js';
import { AdvisorySyncService } from './advisory-sync.service.js';
import { DependencyAlertsService } from './dependency-alerts.service.js';
import { DependencyScanCoreModule } from './dependency-scan-core.module.js';
import { DependencyScanJobs } from './dependency-scan.jobs.js';
import { SecurityAdminController, SecurityAlertsController } from './security-alerts.controller.js';
import { SecurityAlertsService } from './security-alerts.service.js';

/**
 * Dependency security alerts (Phase 22, ADR-074): advisory data, the scan
 * queue, matching and the "Güvenlik" tab.
 */
@Module({
  imports: [RbacModule, GitModule, NotificationWriterModule, RepositoriesModule, DependencyScanCoreModule],
  controllers: [SecurityAlertsController, SecurityAdminController],
  providers: [AdvisoryImporter, AdvisorySyncService, DependencyAlertsService, DependencyScanJobs, SecurityAlertsService],
  exports: [AdvisorySyncService, DependencyScanJobs, DependencyAlertsService],
})
export class SecurityAlertsModule {}
