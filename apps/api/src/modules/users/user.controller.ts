import { Body, Controller, Get, Patch } from '@nestjs/common';
import { UpdateUserPreferencesSchema, isLocale, type CurrentUser, type UpdateUserPreferences, type UserPreferences } from '@tayyar/shared';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import { AllowPat, CurrentAuth, CurrentSession, type AuthContext } from '../auth/auth.decorators.js';
import type { ValidSession } from '../auth/session.service.js';
import { EmailOutboxService } from '../email/email-outbox.service.js';

const PREFERENCE_FIELDS = { emailNotifications: true, emailMentions: true, locale: true } as const;

function toPreferences(user: { emailNotifications: boolean; emailMentions: boolean; locale: string | null }, emailAvailable: boolean): UserPreferences {
  return { emailNotifications: user.emailNotifications, emailMentions: user.emailMentions, locale: isLocale(user.locale) ? user.locale : null, emailAvailable };
}

/** The caller's own profile; the first route usable with a PAT (api:read). */
@Controller('v1/user')
export class UserController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly email: EmailOutboxService,
  ) {}

  @AllowPat('api:read')
  @Get()
  me(@CurrentAuth() auth: AuthContext): CurrentUser {
    const { id, username, displayName, email, systemRole } = auth.user;
    return { id, username, displayName, email, systemRole };
  }

  /** Ayarlar → Bildirimler (ADR-048 §6) and the interface language (ADR-084); session only. */
  @Get('preferences')
  async preferences(@CurrentSession() current: ValidSession): Promise<UserPreferences> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: current.user.id }, select: PREFERENCE_FIELDS });
    return toPreferences(user, this.email.enabled);
  }

  @Patch('preferences')
  async updatePreferences(
    @CurrentSession() current: ValidSession,
    @Body({ schema: UpdateUserPreferencesSchema }) body: UpdateUserPreferences,
  ): Promise<UserPreferences> {
    const user = await this.prisma.user.update({
      where: { id: current.user.id },
      data: { emailNotifications: body.emailNotifications, emailMentions: body.emailMentions, locale: body.locale },
      select: PREFERENCE_FIELDS,
    });
    return toPreferences(user, this.email.enabled);
  }
}
