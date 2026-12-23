import { Module } from '@nestjs/common';
import { RbacModule } from '../rbac/rbac.module.js';
import { RepositoriesModule } from '../repositories/repositories.module.js';
import { NotificationsController } from './notifications.controller.js';
import { NotificationsService } from './notifications.service.js';

/** Reading and marking notifications; writing them is NotificationWriterModule. */
@Module({
  imports: [RbacModule, RepositoriesModule],
  controllers: [NotificationsController],
  providers: [NotificationsService],
})
export class NotificationsModule {}
