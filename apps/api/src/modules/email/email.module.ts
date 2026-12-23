import { Global, Module } from '@nestjs/common';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import { AdminEmailController } from './admin-email.controller.js';
import { EmailOutboxService } from './email-outbox.service.js';
import { EmailSenderJobs } from './email-sender.jobs.js';
import { MAIL_TRANSPORT, smtpTransport } from './mail-transport.js';

/** Global: password reset and notifications queue e-mails (ADR-048). */
@Global()
@Module({
  controllers: [AdminEmailController],
  providers: [
    EmailOutboxService,
    EmailSenderJobs,
    { provide: MAIL_TRANSPORT, useFactory: (config: AppConfig) => smtpTransport(config), inject: [APP_CONFIG] },
  ],
  exports: [EmailOutboxService, EmailSenderJobs],
})
export class EmailModule {}
