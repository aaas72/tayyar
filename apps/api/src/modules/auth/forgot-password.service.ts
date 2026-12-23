import { Inject, Injectable, Logger } from '@nestjs/common';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import type { ClientContext } from '../../core/http/client-context.js';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { EmailOutboxService } from '../email/email-outbox.service.js';
import { ResetTokenService } from './reset-token.service.js';

/** ADR-048 §5. */
export const SELF_RESET_TTL_MS = 30 * 60_000;
export const FORGOT_LIMITS = { ipPerMinute: 5, accountPer15Minutes: 1, accountPerDay: 5 } as const;
/** Every answer takes at least this long, so the work done for a real account is not visible in the timing. */
export const FORGOT_MIN_RESPONSE_MS = 400;

type Outcome = 'queued' | 'no_account' | 'inactive' | 'account_limited' | 'ip_limited';

const MAX_TRACKED_IPS = 10_000;

/**
 * Self-service password reset by e-mail (ADR-048 §5). The caller always gets
 * the same 202 after the same minimum time; whether an e-mail was queued is
 * only in the audit log.
 */
@Injectable()
export class ForgotPasswordService {
  private readonly logger = new Logger('ForgotPassword');
  /** requests per IP in the current minute; single API instance (ADR-005) */
  private readonly perIp = new Map<string, { windowStart: number; count: number }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: EmailOutboxService,
    private readonly resetTokens: ResetTokenService,
    private readonly audit: AuditService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  get enabled(): boolean {
    return this.outbox.enabled;
  }

  async request(login: string, client: ClientContext): Promise<void> {
    const started = performance.now();
    try {
      await this.handle(login, client);
    } catch (error) {
      // The answer stays the same; the failure is logged without the login.
      this.logger.error(`forgot password request failed: ${(error as Error).name}`);
    }
    const left = FORGOT_MIN_RESPONSE_MS - (performance.now() - started);
    if (left > 0) await new Promise((r) => setTimeout(r, left));
  }

  private async handle(login: string, client: ClientContext): Promise<void> {
    const ipAllowed = this.countIp(client.ip);
    const user = await this.prisma.user.findUnique({
      where: login.includes('@') ? { email: login } : { username: login },
      select: { id: true, username: true, email: true, status: true, passwordHash: true },
    });
    await this.prisma.$transaction(async (tx) => {
      let outcome: Outcome;
      if (!ipAllowed) outcome = 'ip_limited';
      else if (!user) outcome = 'no_account';
      // Not yet activated accounts have no password: they need the admin's activation link.
      else if (user.status !== 'ACTIVE' || !user.passwordHash) outcome = 'inactive';
      else if (await this.accountLimited(tx, user.id)) outcome = 'account_limited';
      else {
        const link = await this.resetTokens.issue(tx, user.id, 'RESET', null, SELF_RESET_TTL_MS);
        const token = new URL(link.url).hash.replace(/^#token=/, '');
        await this.outbox.enqueue(tx, {
          template: 'password_reset',
          to: user.email,
          recipientId: user.id,
          payload: { username: user.username, minutes: SELF_RESET_TTL_MS / 60_000 },
          secret: token,
        });
        outcome = 'queued';
      }
      await this.audit.record(tx, {
        action: 'auth.password.reset_requested',
        actor: user ? { type: 'USER', id: user.id, username: user.username } : { type: 'USER', id: null, username: login },
        ...(user ? { target: { type: 'user' as const, id: user.id } } : {}),
        client,
        metadata: { outcome },
      });
    });
  }

  /** At most one e-mail per 15 minutes and five per day per account. */
  private async accountLimited(tx: Parameters<Parameters<PrismaService['$transaction']>[0]>[0], userId: string): Promise<boolean> {
    // Serialise concurrent requests for the same account.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(7302101, hashtext(${userId}))`;
    const now = this.clock.now().getTime();
    const recent = await tx.emailOutbox.findMany({
      where: { recipientId: userId, template: 'password_reset', createdAt: { gt: new Date(now - 86_400_000) } },
      select: { createdAt: true },
    });
    return recent.length >= FORGOT_LIMITS.accountPerDay || recent.some((r) => r.createdAt.getTime() > now - 15 * 60_000);
  }

  private countIp(ip: string | null): boolean {
    const key = ip ?? 'unknown';
    const now = this.clock.now().getTime();
    const entry = this.perIp.get(key);
    if (!entry || now - entry.windowStart >= 60_000) {
      if (this.perIp.size >= MAX_TRACKED_IPS) this.prune(now);
      this.perIp.set(key, { windowStart: now, count: 1 });
      return true;
    }
    entry.count++;
    return entry.count <= FORGOT_LIMITS.ipPerMinute;
  }

  private prune(now: number): void {
    for (const [k, v] of this.perIp) if (now - v.windowStart >= 60_000) this.perIp.delete(k);
    if (this.perIp.size >= MAX_TRACKED_IPS) this.perIp.clear();
  }
}
