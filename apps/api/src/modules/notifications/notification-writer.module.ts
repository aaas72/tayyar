import { Module } from '@nestjs/common';
import { RbacModule } from '../rbac/rbac.module.js';
import { NotificationWriter } from './notification-writer.js';

@Module({
  imports: [RbacModule],
  providers: [NotificationWriter],
  exports: [NotificationWriter],
})
export class NotificationWriterModule {}
