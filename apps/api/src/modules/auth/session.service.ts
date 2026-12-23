import { Inject, Injectable } from '@nestjs/common';
import type { Session, SessionState, SystemRole, User } from '../../generated/prisma/client.js';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import { generateToken, hmacBase64Url, safeEqual, sha256 } from '../../core/crypto/tokens.js';
import type { ClientContext } from '../../core/http/client-context.js';
import { PrismaService, type Db } from '../../core/prisma/prisma.service.js';

/** `__Host-` = Secure, Path=/, no Domain: cannot be set by a sibling host. */
export const SESSION_COOKIE = '__Host-tayyar_session';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** SECURITY_ARCHITECTURE §5.3. Elevated roles get shorter sessions. */
const ELEVATED: ReadonlySet<SystemRole> = new Set(['ADMIN', 'AUDITOR']);
export const SESSION_LIFETIMES = {
  MFA_PENDING: { idle: 5 * MINUTE, absolute: 5 * MINUTE },
  MFA_ENROLLMENT: { idle: 15 * MINUTE, absolute: 15 * MINUTE },
  ACTIVE: { idle: 8 * HOUR, absolute: 7 * DAY },
  ACTIVE_ELEVATED: { idle: 1 * HOUR, absolute: 12 * HOUR },
} as const;

/** last_seen_at / idle extension is written at most this often. */
const TOUCH_INTERVAL = MINUTE;

export const MAX_MFA_FAILURES = 5;

export type RevokeReason =
  | 'logout'
  | 'rotated'
  | 'user_revoked'
  | 'password_changed'
  | 'password_reset'
  | 'password_set'
  | 'user_deleted'
  | 'suspended'
  | 'role_changed'
  | 'mfa_reset'
  | 'mfa_failed'
  | 'mfa_disabled';

export type SessionUser = Pick<
  User,
  'id' | 'username' | 'email' | 'displayName' | 'systemRole' | 'status' | 'passwordHash'
> & Partial<Pick<User, 'locale'>>;

export interface ValidSession {
  session: Session;
  user: SessionUser;
  /** The raw token from the cookie; only used to derive the CSRF token. */
  token: string;
}

function lifetime(state: SessionState, role: SystemRole) {
  if (state !== 'ACTIVE') return SESSION_LIFETIMES[state];
  return ELEVATED.has(role) ? SESSION_LIFETIMES.ACTIVE_ELEVATED : SESSION_LIFETIMES.ACTIVE;
}

const USER_FIELDS = {
  id: true,
  username: true,
  email: true,
  displayName: true,
  locale: true,
  systemRole: true,
  status: true,
  passwordHash: true,
} as const;

@Injectable()
export class SessionService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** Creates a session; the token is returned once and only its hash is stored. */
  async create(
    db: Db,
    user: Pick<User, 'id' | 'systemRole'>,
    state: SessionState,
    client: ClientContext,
  ): Promise<{ token: string; session: Session }> {
    const token = generateToken();
    const now = this.clock.now();
    const { idle, absolute } = lifetime(state, user.systemRole);
    const session = await db.session.create({
      data: {
        userId: user.id,
        tokenHash: sha256(token),
        state,
        ip: client.ip,
        userAgent: client.userAgent,
        createdAt: now,
        lastSeenAt: now,
        idleExpiresAt: new Date(now.getTime() + idle),
        absoluteExpiresAt: new Date(now.getTime() + absolute),
      },
    });
    return { token, session };
  }

  /**
   * Looks up the session for a cookie value. Returns null when it is unknown,
   * revoked, idle or absolutely expired, or the user is not ACTIVE (checked on
   * every request, so a suspension takes effect immediately).
   */
  async validate(token: string | undefined): Promise<ValidSession | null> {
    if (!token || token.length > 128) return null;
    const found = await this.prisma.session.findUnique({
      where: { tokenHash: sha256(token) },
      include: { user: { select: USER_FIELDS } },
    });
    if (!found) return null;
    const { user, ...session } = found;
    const now = this.clock.now();
    if (
      session.revokedAt !== null ||
      session.idleExpiresAt <= now ||
      session.absoluteExpiresAt <= now ||
      user.status !== 'ACTIVE'
    ) {
      return null;
    }
    return { session: await this.touch(session, user.systemRole, now), user, token };
  }

  /** Sliding idle window, written at most once a minute; never past absolute. */
  private async touch(session: Session, role: SystemRole, now: Date): Promise<Session> {
    if (now.getTime() - session.lastSeenAt.getTime() < TOUCH_INTERVAL) return session;
    const { idle } = lifetime(session.state, role);
    const idleExpiresAt = new Date(Math.min(now.getTime() + idle, session.absoluteExpiresAt.getTime()));
    // Conditional update: a concurrent revoke is not undone.
    await this.prisma.session.updateMany({
      where: { id: session.id, revokedAt: null },
      data: { lastSeenAt: now, idleExpiresAt },
    });
    return { ...session, lastSeenAt: now, idleExpiresAt };
  }

  /** Revokes one session; returns false if it was already revoked. */
  async revoke(db: Db, sessionId: string, reason: RevokeReason): Promise<boolean> {
    const { count } = await db.session.updateMany({
      where: { id: sessionId, revokedAt: null },
      data: { revokedAt: this.clock.now(), revokedReason: reason },
    });
    return count === 1;
  }

  /** Revokes every live session of a user, optionally keeping one. */
  async revokeAllForUser(db: Db, userId: string, reason: RevokeReason, exceptSessionId?: string): Promise<number> {
    const { count } = await db.session.updateMany({
      where: { userId, revokedAt: null, ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}) },
      data: { revokedAt: this.clock.now(), revokedReason: reason },
    });
    return count;
  }

  /** Revokes the session behind a raw cookie value, if any (login fixation). */
  async revokeByToken(db: Db, token: string | undefined, reason: RevokeReason): Promise<void> {
    if (!token || token.length > 128) return;
    await db.session.updateMany({
      where: { tokenHash: sha256(token), revokedAt: null },
      data: { revokedAt: this.clock.now(), revokedReason: reason },
    });
  }

  /** Session rotation: the current session ends, a new token is issued. */
  async rotate(
    db: Db,
    current: Session,
    user: Pick<User, 'id' | 'systemRole'>,
    state: SessionState,
    client: ClientContext,
  ): Promise<{ token: string; session: Session }> {
    await this.revoke(db, current.id, 'rotated');
    return this.create(db, user, state, client);
  }

  /**
   * Counts a wrong MFA code; at MAX_MFA_FAILURES the session is revoked.
   * Atomic, so parallel guesses cannot exceed the limit.
   */
  async recordMfaFailure(db: Db, sessionId: string): Promise<{ revoked: boolean }> {
    const [row] = await db.$queryRaw<{ mfa_failed_attempts: number }[]>`
      UPDATE sessions SET mfa_failed_attempts = mfa_failed_attempts + 1
      WHERE id = ${sessionId}::uuid AND revoked_at IS NULL
      RETURNING mfa_failed_attempts`;
    if (!row) return { revoked: true };
    if (row.mfa_failed_attempts >= MAX_MFA_FAILURES) {
      await this.revoke(db, sessionId, 'mfa_failed');
      return { revoked: true };
    }
    return { revoked: false };
  }

  /** SECURITY §7: derived from the session token, not stored. */
  csrfToken(sessionToken: string): string {
    return hmacBase64Url(sessionToken, 'tayyar-csrf-v1');
  }

  verifyCsrf(sessionToken: string, presented: string | undefined): boolean {
    return typeof presented === 'string' && safeEqual(this.csrfToken(sessionToken), presented);
  }
}
