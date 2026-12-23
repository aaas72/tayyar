import { isLocale } from '@tayyar/shared';
import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { EmailOutboxService } from './email-outbox.service.js';
import { isEmailTemplate, nextAttemptAt, renderEmail } from './email-templates.js';
import { MAIL_TRANSPORT, type MailTransport } from './mail-transport.js';

export const SEND_INTERVAL_MS = 15_000;
export const SEND_BATCH = 20;
/** A claimed row is invisible to other senders this long (a crash mid-send retries it after). */
const CLAIM_SECONDS = 120;

export interface SendResult {
  sent: number;
  retrying: number;
  failed: number;
}

/**
 * Sends the outbox (ADR-048 §3): every 15 s, 20 at a time. Rows are claimed
 * in a short transaction (FOR UPDATE SKIP LOCKED) and sent outside it, so a
 * slow SMTP server never holds a database transaction open.
 */
@Injectable()
export class EmailSenderJobs implements OnApplicationBootstrap {
  private readonly logger = new Logger('EmailSender');
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: EmailOutboxService,
    private readonly registry: SchedulerRegistry,
    @Inject(MAIL_TRANSPORT) private readonly transport: MailTransport | null,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.SCHEDULER_ENABLED || !this.transport) return;
    const handle = setInterval(() => void this.sendNow(), SEND_INTERVAL_MS);
    handle.unref();
    this.registry.addInterval('email-sender', handle);
  }

  /** One pass over the due rows; never overlaps itself. */
  async sendNow(): Promise<SendResult> {
    const result: SendResult = { sent: 0, retrying: 0, failed: 0 };
    if (this.running || !this.transport) return result;
    this.running = true;
    try {
      const claimed = await this.prisma.$queryRaw<{ id: string }[]>`
        UPDATE email_outbox SET next_attempt_at = now() + make_interval(secs => ${CLAIM_SECONDS})
        WHERE id IN (
          SELECT id FROM email_outbox
          WHERE status = 'PENDING' AND next_attempt_at <= now()
          ORDER BY next_attempt_at
          LIMIT ${SEND_BATCH}
          FOR UPDATE SKIP LOCKED)
        RETURNING id`;
      if (claimed.length === 0) return result;
      const rows = await this.prisma.emailOutbox.findMany({
        where: { id: { in: claimed.map((r) => r.id) } },
        include: { recipient: { select: { status: true, username: true, locale: true } } },
        orderBy: { createdAt: 'asc' },
      });
      for (const row of rows) result[await this.sendOne(row, this.transport)]++;
      this.logger.log(`sent=${result.sent} retrying=${result.retrying} failed=${result.failed}`);
      return result;
    } catch (error) {
      this.logger.error(`e-mail pass failed: ${(error as Error).name}`);
      return result;
    } finally {
      this.running = false;
    }
  }

  private async sendOne(
    row: { id: string; template: string; toAddress: string; payload: unknown; secret: Uint8Array | null; attempts: number; recipient: { status: string; locale?: string | null } | null },
    transport: MailTransport,
  ): Promise<keyof SendResult> {
    const attempts = row.attempts + 1;
    // Nothing goes to a suspended or deactivated account (ADR-048 §6).
    if (row.recipient && row.recipient.status !== 'ACTIVE') return this.fail(row.id, attempts, 'recipient_inactive');
    if (!isEmailTemplate(row.template)) return this.fail(row.id, attempts, 'unknown_template');
    let mail;
    try {
      const secret = this.outbox.openSecret(row.template, row.toAddress, row.secret);
      // The recipient's language (ADR-084), else the installation's default.
      const locale = isLocale(row.recipient?.locale) ? row.recipient.locale : this.config.TAYYAR_DEFAULT_LOCALE;
      mail = renderEmail(row.template, (row.payload ?? {}) as Record<string, unknown>, secret, { publicUrl: this.outbox.publicUrl, locale });
    } catch {
      return this.fail(row.id, attempts, 'render_failed');
    }
    try {
      await transport.send({ to: row.toAddress, ...mail });
    } catch (error) {
      const code = smtpErrorCode(error);
      // 5xx: the server refused for good (bad address, policy); retrying cannot help.
      const permanent = /:5\d\d$/.test(code);
      const next = permanent ? null : nextAttemptAt(attempts, this.clock.now());
      if (!next) return this.fail(row.id, attempts, code);
      await this.prisma.emailOutbox.update({ where: { id: row.id }, data: { attempts, nextAttemptAt: next, lastError: code } });
      return 'retrying';
    }
    await this.prisma.emailOutbox.update({
      where: { id: row.id },
      data: { status: 'SENT', attempts, sentAt: this.clock.now(), payload: Prisma.DbNull, secret: null, lastError: null },
    });
    return 'sent';
  }

  /** FAILED keeps no body or secret either. */
  private async fail(id: string, attempts: number, code: string): Promise<'failed'> {
    await this.prisma.emailOutbox.update({ where: { id }, data: { status: 'FAILED', attempts, lastError: code, payload: Prisma.DbNull, secret: null } });
    return 'failed';
  }
}

/** A short code from a nodemailer error (e.g. "EENVELOPE:550"); never the server's text, which may echo addresses. */
export function smtpErrorCode(error: unknown): string {
  const e = (error ?? {}) as { code?: unknown; responseCode?: unknown };
  const code = typeof e.code === 'string' && /^[A-Z_]{2,32}$/.test(e.code) ? e.code : 'ERROR';
  return typeof e.responseCode === 'number' && e.responseCode >= 200 && e.responseCode < 600 ? `${code}:${e.responseCode}` : code;
}
