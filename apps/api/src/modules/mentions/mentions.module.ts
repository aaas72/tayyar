import { Module } from '@nestjs/common';
import { IssueLinksModule } from '../issue-links/issue-links.module.js';
import { NotificationWriterModule } from '../notifications/notification-writer.module.js';
import { RbacModule } from '../rbac/rbac.module.js';
import { RepositoriesModule } from '../repositories/repositories.module.js';
import { MentionsController } from './mentions.controller.js';
import { MentionService } from './mention.service.js';
import { MentionsInterceptor } from './mentions.interceptor.js';

/**
 * Mentions (ADR-070), below issues and pull requests: both use it, so it
 * depends only on the access check (IssueLinks), the notification writer
 * and, for its suggestion endpoint, Rbac and the repository resolver.
 */
@Module({
  imports: [RbacModule, RepositoriesModule, IssueLinksModule, NotificationWriterModule],
  controllers: [MentionsController],
  providers: [MentionService, MentionsInterceptor],
  exports: [MentionService, MentionsInterceptor],
})
export class MentionsModule {}
