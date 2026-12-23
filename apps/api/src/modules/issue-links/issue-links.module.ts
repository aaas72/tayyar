import { Module } from '@nestjs/common';
import { NotificationWriterModule } from '../notifications/notification-writer.module.js';
import { RbacModule } from '../rbac/rbac.module.js';
import { IssueAccess } from './issue-access.js';
import { IssueLinksService } from './issue-links.service.js';

/**
 * Below pull requests, ref updates and issues (SYSTEM_ARCHITECTURE §5.2
 * IssueLinks): all three use it, so it depends only on Rbac, the audit log
 * and the notification writer.
 */
@Module({
  imports: [RbacModule, NotificationWriterModule],
  providers: [IssueAccess, IssueLinksService],
  exports: [IssueAccess, IssueLinksService],
})
export class IssueLinksModule {}
