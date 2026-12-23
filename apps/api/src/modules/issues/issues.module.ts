import { Module } from '@nestjs/common';
import { MentionsModule } from '../mentions/mentions.module.js';
import { IssueLinksModule } from '../issue-links/issue-links.module.js';
import { NotificationWriterModule } from '../notifications/notification-writer.module.js';
import { RbacModule } from '../rbac/rbac.module.js';
import { RepositoriesModule } from '../repositories/repositories.module.js';
import { IssueCommentsService } from './issue-comments.service.js';
import { IssuesController, UserIssuesController } from './issues.controller.js';
import { IssuesService } from './issues.service.js';
import { LabelsService } from './labels.service.js';
import { UserIssuesService } from './user-issues.service.js';

/** Issues, labels and their conversation (Phase 11, ADR-058; SYSTEM_ARCHITECTURE §5.2 IssueModule). */
@Module({
  imports: [RbacModule, RepositoriesModule, NotificationWriterModule, IssueLinksModule, MentionsModule],
  controllers: [IssuesController, UserIssuesController],
  providers: [IssuesService, IssueCommentsService, LabelsService, UserIssuesService],
})
export class IssuesModule {}
