import { Module } from '@nestjs/common';
import { MentionsModule } from '../mentions/mentions.module.js';
import { CiTriggerModule } from '../ci-trigger/ci-trigger.module.js';
import { PagesCoreModule } from '../pages/pages-core.module.js';
import { CodeOwnersModule } from '../code-owners/code-owners.module.js';
import { BranchProtectionModule } from '../branch-protection/branch-protection.module.js';
import { GitModule } from '../git/git.module.js';
import { IssueLinksModule } from '../issue-links/issue-links.module.js';
import { NotificationWriterModule } from '../notifications/notification-writer.module.js';
import { RbacModule } from '../rbac/rbac.module.js';
import { RefUpdatesModule } from '../ref-updates/ref-updates.module.js';
import { RepositoriesModule } from '../repositories/repositories.module.js';
import { PullRequestsController } from './pull-requests.controller.js';
import { PullConversationService } from './pull-conversation.service.js';
import { PullMergeService } from './pull-merge.service.js';
import { PullRequestsService } from './pull-requests.service.js';
import { PullReviewsService } from './pull-reviews.service.js';

/** Pull requests (Phase 6, ADR-042) with reviews and merge conditions (Phase 7, ADR-043; SYSTEM_ARCHITECTURE §5 PullRequestModule, CodeReviewModule). */
@Module({
  imports: [RbacModule, GitModule, RepositoriesModule, RefUpdatesModule, NotificationWriterModule, BranchProtectionModule, IssueLinksModule, CiTriggerModule, PagesCoreModule, MentionsModule, CodeOwnersModule],
  controllers: [PullRequestsController],
  providers: [PullRequestsService, PullMergeService, PullConversationService, PullReviewsService],
  exports: [PullRequestsService],
})
export class PullRequestsModule {}
