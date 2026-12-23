import { Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { NotificationListQuerySchema, UuidParamSchema, type NotificationCount, type NotificationList } from '@tayyar/shared';
import type { z } from 'zod';
import { CurrentSession } from '../auth/auth.decorators.js';
import type { ValidSession } from '../auth/session.service.js';
import { NotificationsService } from './notifications.service.js';

const actor = (s: ValidSession) => ({ userId: s.user.id, systemRole: s.user.systemRole });

/** The caller's in-app notifications (ADR-042 §11); session only. */
@Controller('v1/notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  list(@CurrentSession() current: ValidSession, @Query({ schema: NotificationListQuerySchema }) q: z.infer<typeof NotificationListQuerySchema>): Promise<NotificationList> {
    return this.notifications.list(actor(current), q.filter, q.page);
  }

  @Get('count')
  count(@CurrentSession() current: ValidSession): Promise<NotificationCount> {
    return this.notifications.count(actor(current));
  }

  @Post('read-all')
  @HttpCode(HttpStatus.NO_CONTENT)
  readAll(@CurrentSession() current: ValidSession): Promise<void> {
    return this.notifications.markAllRead(current.user.id);
  }

  @Post(':id/read')
  @HttpCode(HttpStatus.NO_CONTENT)
  read(@CurrentSession() current: ValidSession, @Param('id', { schema: UuidParamSchema }) id: string): Promise<void> {
    return this.notifications.markRead(current.user.id, id);
  }
}
