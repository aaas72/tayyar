import { Module } from '@nestjs/common';
import { CiTriggerModule } from '../ci-trigger/ci-trigger.module.js';
import { GitModule } from '../git/git.module.js';
import { PagesCoreModule } from '../pages/pages-core.module.js';
import { RbacModule } from '../rbac/rbac.module.js';
import { RepositoriesModule } from '../repositories/repositories.module.js';
import { CiAdminController } from './ci-admin.controller.js';
import { CiAdminService } from './ci-admin.service.js';
import { CiSecretsService } from './ci-secrets.service.js';
import { CiController } from './ci.controller.js';
import { CiService } from './ci.service.js';
import { CiRunnerService } from './ci-runner.service.js';

/**
 * Built-in CI (Phase 12, ADR-060): the runner's internal API (leases,
 * source, logs, results, sweep), runs and logs for users, secrets and the
 * ADMIN settings. Runs are created below, in CiTrigger.
 */
@Module({
  imports: [RbacModule, GitModule, RepositoriesModule, CiTriggerModule, PagesCoreModule],
  controllers: [CiController, CiAdminController],
  providers: [CiRunnerService, CiService, CiSecretsService, CiAdminService],
  exports: [CiRunnerService],
})
export class CiModule {}
