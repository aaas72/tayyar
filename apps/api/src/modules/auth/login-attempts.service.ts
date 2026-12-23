import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import type { Db } from '../../core/prisma/prisma.service.js';

/**
 * Account-based progressive delay (SECURITY_ARCHITECTURE §5.1). Accounts are
 * never locked permanently (that would let anyone lock anyone out). From the
 * FREE_FAILURES-th consecutive failure on, each failure locks the account
 * for 1, 2, 4, 8, then at most 15 minutes. While locked the password is not
 * checked and the answer is 429. A successful login resets the counter.
 */
export const FREE_FAILURES = 5;
export const MAX_LOCK_MINUTES = 15;

export function lockMinutes(failures: number): number {
  if (failures < FREE_FAILURES) return 0;
  return Math.min(2 ** (failures - FREE_FAILURES), MAX_LOCK_MINUTES);
}

/** Bound on the unknown-name mirror, so it cannot grow without limit. */
const MAX_UNKNOWN_ENTRIES = 10_000;

@Injectable()
export class LoginAttemptsService {
  /**
   * Same counter for names that match no account, kept in memory, so a 429
   * does not reveal whether an account exists. Single API instance (ADR-005);
   * Redis when scaled out.
   */
  private readonly unknown = new Map<string, { failures: number; lockedUntil: number }>();

  constructor(@Inject(CLOCK) private readonly clock: Clock) {}

  /** Seconds until the lock ends, or 0 if not locked. */
  retryAfter(lockedUntil: Date | null): number {
    if (!lockedUntil) return 0;
    return Math.max(0, Math.ceil((lockedUntil.getTime() - this.clock.now().getTime()) / 1000));
  }

  /** Atomic increment; returns the lock end if this failure starts one. */
  async recordFailure(db: Db, userId: string): Promise<Date | null> {
    const now = this.clock.now();
    const [row] = await db.$queryRaw<{ locked_until: Date | null; failed_login_count: number }[]>`
      UPDATE users
      SET failed_login_count = failed_login_count + 1,
          locked_until = CASE
            WHEN failed_login_count + 1 >= ${FREE_FAILURES}
            THEN ${now}::timestamptz + make_interval(mins => LEAST(power(2, failed_login_count + 1 - ${FREE_FAILURES})::int, ${MAX_LOCK_MINUTES}))
            ELSE locked_until
          END
      WHERE id = ${userId}::uuid
      RETURNING locked_until, failed_login_count`;
    return row?.locked_until && row.locked_until > now ? row.locked_until : null;
  }

  async recordSuccess(db: Db, userId: string): Promise<void> {
    await db.user.update({
      where: { id: userId },
      data: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: this.clock.now() },
    });
  }

  unknownLockedUntil(login: string): Date | null {
    const entry = this.unknown.get(login);
    return entry && entry.lockedUntil > this.clock.now().getTime() ? new Date(entry.lockedUntil) : null;
  }

  recordUnknownFailure(login: string): void {
    const now = this.clock.now().getTime();
    const failures = (this.unknown.get(login)?.failures ?? 0) + 1;
    this.unknown.delete(login); // re-insert: Map order = least recently failed first
    this.unknown.set(login, { failures, lockedUntil: now + lockMinutes(failures) * 60_000 });
    if (this.unknown.size > MAX_UNKNOWN_ENTRIES) {
      const oldest = this.unknown.keys().next().value;
      if (oldest !== undefined) this.unknown.delete(oldest);
    }
  }
}
