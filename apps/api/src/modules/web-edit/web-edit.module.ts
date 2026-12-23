import { Module } from '@nestjs/common';
import { BranchProtectionModule } from '../branch-protection/branch-protection.module.js';
import { GitModule } from '../git/git.module.js';
import { PullRequestsModule } from '../pull-requests/pull-requests.module.js';
import { RbacModule } from '../rbac/rbac.module.js';
import { RefUpdatesModule } from '../ref-updates/ref-updates.module.js';
import { RepositoriesModule } from '../repositories/repositories.module.js';
import { SecretScanModule } from '../secret-scan/secret-scan.module.js';
import { EditContextService } from './edit-context.service.js';
import { WebCommitService } from './web-commit.service.js';
import { WebEditController } from './web-edit.controller.js';

/** Browser file editing and upload (Phase 16, ADR-067). */
@Module({
  imports: [RbacModule, GitModule, RepositoriesModule, RefUpdatesModule, BranchProtectionModule, SecretScanModule, PullRequestsModule],
  controllers: [WebEditController],
  providers: [WebCommitService, EditContextService],
  // Suggestions commits through it (ADR-072 §8)
  exports: [WebCommitService],
})
export class WebEditModule {}
