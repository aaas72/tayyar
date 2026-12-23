import { Module } from '@nestjs/common';
import { GitModule } from '../git/git.module.js';
import { NotificationWriterModule } from '../notifications/notification-writer.module.js';
import { RbacModule } from '../rbac/rbac.module.js';
import { CodeOwnersService } from './code-owners.service.js';

/**
 * Code owners (Phase 21, ADR-073): below pull requests and ref updates,
 * which both ask it; depends only on Git, access, notifications and audit.
 */
@Module({
  imports: [GitModule, RbacModule, NotificationWriterModule],
  providers: [CodeOwnersService],
  exports: [CodeOwnersService],
})
export class CodeOwnersModule {}
