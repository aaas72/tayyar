import { Module } from '@nestjs/common';
import { CodeOwnersModule } from '../code-owners/code-owners.module.js';
import { CiTriggerModule } from '../ci-trigger/ci-trigger.module.js';
import { CodeSearchCoreModule } from '../code-search/code-search-core.module.js';
import { DependencyScanCoreModule } from '../security-alerts/dependency-scan-core.module.js';
import { PagesCoreModule } from '../pages/pages-core.module.js';
import { BranchProtectionModule } from '../branch-protection/branch-protection.module.js';
import { GitModule } from '../git/git.module.js';
import { IssueLinksModule } from '../issue-links/issue-links.module.js';
import { NotificationWriterModule } from '../notifications/notification-writer.module.js';
import { RefUpdatesService } from './ref-updates.service.js';

/**
 * Below repositories, transport and pull requests: all three report moved
 * branches here (ADR-042 §4), so it depends only on Git, the database and
 * the notification writer, branch protection rules, issue links and CI
 * triggers.
 */
@Module({
  imports: [GitModule, NotificationWriterModule, BranchProtectionModule, IssueLinksModule, CiTriggerModule, PagesCoreModule, CodeSearchCoreModule, DependencyScanCoreModule, CodeOwnersModule],
  providers: [RefUpdatesService],
  exports: [RefUpdatesService],
})
export class RefUpdatesModule {}
