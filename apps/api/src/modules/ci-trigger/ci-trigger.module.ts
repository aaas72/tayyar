import { Module } from '@nestjs/common';
import { GitModule } from '../git/git.module.js';
import { NotificationWriterModule } from '../notifications/notification-writer.module.js';
import { CiNotifier } from './ci-notifier.js';
import { CiTriggerService } from './ci-trigger.service.js';

/**
 * Below ref updates and pull requests (ADR-060 §3): both start CI runs
 * inside their own transaction, so this depends only on Git, the database
 * and the notification writer.
 */
@Module({
  imports: [GitModule, NotificationWriterModule],
  providers: [CiTriggerService, CiNotifier],
  exports: [CiTriggerService, CiNotifier],
})
export class CiTriggerModule {}
