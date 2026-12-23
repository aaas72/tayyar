import { Inject, Injectable } from '@nestjs/common';
import type { LoginRequest, LoginStatus } from '@tayyar/shared';
import type { Session, SessionState } from '../../generated/prisma/client.js';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import type { ClientContext } from '../../core/http/client-context.js';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { LoginAttemptsService } from './login-attempts.service.js';
import { MfaService } from './mfa.service.js';
import { PasswordService } from './password.service.js';
import { SessionService, type ValidSession } from './session.service.js';

export type LoginResult =
  | { kind: 'ok'; status: LoginStatus; token: string; session: Session }
  | { kind: 'invalid' }
  | { kind: 'locked'; retryAfterSeconds: number };

const STATUS_BY_STATE: Record<SessionState, LoginStatus> = {
  ACTIVE: 'ACTIVE',
  MFA_PENDING: 'MFA_REQUIRED',
  MFA_ENROLLMENT: 'MFA_ENROLLMENT_REQUIRED',
};

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly sessions: SessionService,
    private readonly attempts: LoginAttemptsService,
    private readonly audit: AuditService,
    private readonly mfa: MfaService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /**
   * Password step of the login (SECURITY §5.1, §5.3). Every failure looks the
   * same to the client (unknown user, wrong password, not activated, not
   * ACTIVE); the audit record keeps the real reason for administrators.
   */
  async login(input: LoginRequest, previousToken: string | undefined, client: ClientContext): Promise<LoginResult> {
    const byEmail = input.login.includes('@');
    const user = await this.prisma.user.findUnique({
      where: byEmail ? { email: input.login } : { username: input.login },
      include: { mfaFactor: { select: { confirmedAt: true } } },
    });

    if (!user) {
      const lockedUntil = this.attempts.unknownLockedUntil(input.login);
      if (lockedUntil) return { kind: 'locked', retryAfterSeconds: this.attempts.retryAfter(lockedUntil) };
      await this.passwords.verify(null, input.password); // same cost as a real check
      this.attempts.recordUnknownFailure(input.login);
      await this.audit.record(this.prisma, {
        action: 'auth.login.failed',
        actor: { type: 'USER', id: null, username: input.login },
        client,
        metadata: { reason: 'unknown_user' },
      });
      const nowLocked = this.attempts.unknownLockedUntil(input.login);
      return nowLocked ? { kind: 'locked', retryAfterSeconds: this.attempts.retryAfter(nowLocked) } : { kind: 'invalid' };
    }

    const actor = { type: 'USER' as const, id: user.id, username: user.username };
    const lockSeconds = this.attempts.retryAfter(user.lockedUntil);
    if (lockSeconds > 0) {
      await this.audit.record(this.prisma, {
        action: 'auth.login.failed',
        actor,
        client,
        metadata: { reason: 'locked', retryAfterSeconds: lockSeconds },
      });
      return { kind: 'locked', retryAfterSeconds: lockSeconds };
    }

    const passwordOk = await this.passwords.verify(user.passwordHash, input.password);
    if (!passwordOk || user.status !== 'ACTIVE') {
      const reason = !user.passwordHash ? 'not_activated' : !passwordOk ? 'bad_password' : `status_${user.status.toLowerCase()}`;
      const lockedUntil = await this.prisma.$transaction(async (tx) => {
        const until = passwordOk ? null : await this.attempts.recordFailure(tx, user.id);
        await this.audit.record(tx, {
          action: 'auth.login.failed',
          actor,
          client,
          metadata: { reason, ...(until ? { lockedUntil: until.toISOString() } : {}) },
        });
        return until;
      });
      return lockedUntil ? { kind: 'locked', retryAfterSeconds: this.attempts.retryAfter(lockedUntil) } : { kind: 'invalid' };
    }

    const state: SessionState = this.mfa.active && user.mfaFactor?.confirmedAt
      ? 'MFA_PENDING'
      : this.mfa.requiredFor(user.systemRole)
        ? 'MFA_ENROLLMENT'
        : 'ACTIVE';
    const rehash = user.passwordHash && this.passwords.needsRehash(user.passwordHash)
      ? await this.passwords.hash(input.password)
      : null;

    const { token, session } = await this.prisma.$transaction(async (tx) => {
      // Session fixation: whatever session the browser brought is ended.
      await this.sessions.revokeByToken(tx, previousToken, 'rotated');
      await this.attempts.recordSuccess(tx, user.id);
      if (rehash) await tx.user.update({ where: { id: user.id }, data: { passwordHash: rehash } });
      const created = await this.sessions.create(tx, user, state, client);
      await this.audit.record(tx, {
        action: 'auth.login.succeeded',
        actor,
        target: { type: 'session', id: created.session.id },
        client,
        metadata: { state },
      });
      return created;
    });
    return { kind: 'ok', status: STATUS_BY_STATE[state], token, session };
  }

  async logout(current: ValidSession, client: ClientContext): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await this.sessions.revoke(tx, current.session.id, 'logout');
      await this.audit.record(tx, {
        action: 'auth.logout',
        actor: { type: 'USER', id: current.user.id, username: current.user.username },
        target: { type: 'session', id: current.session.id },
        client,
      });
    });
  }

  async listSessions(current: ValidSession) {
    const now = this.clock.now();
    const rows = await this.prisma.session.findMany({
      where: { userId: current.user.id, revokedAt: null, idleExpiresAt: { gt: now }, absoluteExpiresAt: { gt: now } },
      orderBy: { lastSeenAt: 'desc' },
    });
    return rows.map((s) => ({
      id: s.id,
      state: s.state,
      current: s.id === current.session.id,
      ip: s.ip,
      userAgent: s.userAgent,
      createdAt: s.createdAt.toISOString(),
      lastSeenAt: s.lastSeenAt.toISOString(),
    }));
  }

  /** Ends one of the caller's own sessions; other users' ids look unknown. */
  async revokeOwnSession(current: ValidSession, sessionId: string, client: ClientContext): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.session.updateMany({
        where: { id: sessionId, userId: current.user.id, revokedAt: null },
        data: { revokedAt: this.clock.now(), revokedReason: 'user_revoked' },
      });
      if (count === 0) return false;
      await this.audit.record(tx, {
        action: 'session.revoked',
        actor: { type: 'USER', id: current.user.id, username: current.user.username },
        target: { type: 'session', id: sessionId },
        client,
        metadata: { reason: 'user_revoked' },
      });
      return true;
    });
  }
}
