import { ConflictException, Controller, HttpCode, Post } from '@nestjs/common';
import { Client, type ClientContext } from '../../core/http/client-context.js';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { auditActorOf, CurrentAuth, Roles, type AuthContext } from '../auth/auth.decorators.js';
import { EmailOutboxService } from './email-outbox.service.js';

/** ADR-048 §7: an ADMIN sends a test e-mail to their own address. */
@Roles('ADMIN')
@Controller('v1/admin/system')
export class AdminEmailController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: EmailOutboxService,
    private readonly audit: AuditService,
  ) {}

  @Post('test-email')
  @HttpCode(202)
  async testEmail(@CurrentAuth() auth: AuthContext, @Client() client: ClientContext): Promise<{ queued: true; to: string }> {
    if (!this.outbox.enabled) throw new ConflictException('email_disabled');
    const { user } = auth;
    await this.prisma.$transaction(async (tx) => {
      await this.outbox.enqueue(tx, { template: 'admin_test', to: user.email, recipientId: user.id, payload: { username: user.username } });
      await this.audit.record(tx, { action: 'admin.email.test', actor: auditActorOf(auth), target: { type: 'user', id: user.id }, client });
    });
    return { queued: true, to: user.email };
  }
}
