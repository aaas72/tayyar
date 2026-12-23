import { hkdfSync } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import { decrypt, encrypt } from '../../core/crypto/aes-gcm.js';
import type { Db } from '../../core/prisma/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { EmailTemplate } from './email-templates.js';

export interface EmailRequest {
  template: EmailTemplate;
  to: string;
  recipientId: string | null;
  /** template values, no secrets */
  payload: Record<string, Prisma.InputJsonValue>;
  /** stored encrypted, cleared once sent (e.g. a reset token) */
  secret?: string;
}

/**
 * Writes e-mails to the outbox inside the caller's transaction (ADR-048 §3).
 * The secret is encrypted with a key derived from MFA_ENCRYPTION_KEY (HKDF,
 * own label), bound to the template and address.
 */
@Injectable()
export class EmailOutboxService {
  private readonly key: Buffer;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {
    this.key = Buffer.from(hkdfSync('sha256', config.MFA_ENCRYPTION_KEY, Buffer.alloc(0), 'tayyar email_outbox v1', 32));
  }

  /** E-mail is on when SMTP is configured (ADR-048 §1). */
  get enabled(): boolean {
    return Boolean(this.config.SMTP_HOST && this.config.MAIL_FROM);
  }

  /** Link root for e-mails. */
  get publicUrl(): string {
    return this.config.APP_PUBLIC_URL ?? this.config.APP_ORIGINS[0]!;
  }

  /** Queues one e-mail; does nothing while e-mail is off. Returns whether it was queued. */
  async enqueue(db: Db, req: EmailRequest): Promise<boolean> {
    if (!this.enabled) return false;
    await db.emailOutbox.create({
      data: {
        createdAt: this.clock.now(),
        template: req.template,
        toAddress: req.to,
        recipientId: req.recipientId,
        payload: req.payload,
        secret: req.secret === undefined ? null : new Uint8Array(encrypt(Buffer.from(req.secret), this.key, aad(req.template, req.to))),
      },
    });
    return true;
  }

  openSecret(template: string, to: string, data: Uint8Array | null): string | null {
    return data ? decrypt(Buffer.from(data), this.key, aad(template, to)).toString('utf8') : null;
  }
}

const aad = (template: string, to: string) => `email_outbox:${template}:${to.toLowerCase()}`;
