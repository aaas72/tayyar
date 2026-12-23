import { ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import type { MfaVerifyRequest, RecoveryCodesResponse, TotpSetupResponse } from '@tayyar/shared';
import type { Session } from '../../generated/prisma/client.js';
import type { ClientContext } from '../../core/http/client-context.js';
import { PrismaService, type Db } from '../../core/prisma/prisma.service.js';
import { AuditService, type AuditActor } from '../audit/audit.service.js';
import { MfaService } from './mfa.service.js';
import { PasswordService } from './password.service.js';
import { SessionService, type ValidSession } from './session.service.js';

export type MfaVerifyResult =
  | { kind: 'ok'; token: string; session: Session }
  | { kind: 'invalid'; sessionRevoked: boolean };

const actorOf = (s: ValidSession): AuditActor => ({ type: 'USER', id: s.user.id, username: s.user.username });

/** User-facing MFA flows (SECURITY_ARCHITECTURE §5.2, §5.3). */
@Injectable()
export class MfaFlowService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mfa: MfaService,
    private readonly passwords: PasswordService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Second login step from an MFA_PENDING session. Success rotates to a new
   * ACTIVE session. Each wrong code counts; the 5th ends the pending session.
   */
  async verifyLogin(current: ValidSession, input: MfaVerifyRequest, client: ClientContext): Promise<MfaVerifyResult> {
    const actor = actorOf(current);
    const byRecovery = 'recoveryCode' in input;
    const outcome = await this.prisma.$transaction(async (tx) => {
      if (byRecovery) {
        const used = await this.mfa.consumeRecoveryCode(tx, current.user.id, input.recoveryCode);
        if (!used) return null;
        await this.audit.record(tx, {
          action: 'auth.mfa.recovery_code_used',
          actor,
          client,
          metadata: { remaining: used.remaining },
        });
      } else if (!(await this.mfa.verifyCode(tx, current.user.id, input.code))) {
        return null;
      }
      const next = await this.sessions.rotate(tx, current.session, current.user, 'ACTIVE', client);
      await this.audit.record(tx, {
        action: 'auth.mfa.verified',
        actor,
        target: { type: 'session', id: next.session.id },
        client,
        metadata: { method: byRecovery ? 'recovery_code' : 'totp' },
      });
      return next;
    });
    if (outcome) return { kind: 'ok', ...outcome };

    const sessionRevoked = await this.prisma.$transaction(async (tx) => {
      const { revoked } = await this.sessions.recordMfaFailure(tx, current.session.id);
      await this.audit.record(tx, {
        action: 'auth.mfa.failed',
        actor,
        target: { type: 'session', id: current.session.id },
        client,
        metadata: { method: byRecovery ? 'recovery_code' : 'totp', sessionRevoked: revoked },
      });
      return revoked;
    });
    return { kind: 'invalid', sessionRevoked };
  }

  /** Re-authenticates with the password, then hands out a new secret. */
  async setup(current: ValidSession, password: string): Promise<TotpSetupResponse> {
    await this.requirePassword(current, password);
    return this.mfa.beginEnrollment(this.prisma, current.user);
  }

  /**
   * Confirms the pending factor with a code from the app; rotates the session
   * to ACTIVE (this is how an ADMIN leaves MFA_ENROLLMENT) and returns the
   * recovery codes once.
   */
  async confirm(
    current: ValidSession,
    code: string,
    client: ClientContext,
  ): Promise<RecoveryCodesResponse & { token: string; session: Session }> {
    return this.prisma.$transaction(async (tx) => {
      if (!(await this.mfa.verifyCode(tx, current.user.id, code, { pending: true }))) {
        throw new UnauthorizedException('invalid_code');
      }
      const recoveryCodes = await this.mfa.confirm(tx, current.user.id);
      const next = await this.sessions.rotate(tx, current.session, current.user, 'ACTIVE', client);
      await this.audit.record(tx, { action: 'auth.mfa.enabled', actor: actorOf(current), client });
      return { recoveryCodes, ...next };
    });
  }

  /** Not allowed for roles that require MFA; other sessions end. */
  async disable(current: ValidSession, password: string, code: string, client: ClientContext): Promise<void> {
    if (this.mfa.requiredFor(current.user.systemRole)) throw new ForbiddenException('mfa_required_for_role');
    await this.requirePassword(current, password);
    await this.prisma.$transaction(async (tx) => {
      await this.requireCode(tx, current, code);
      await this.mfa.remove(tx, current.user.id);
      const revoked = await this.sessions.revokeAllForUser(tx, current.user.id, 'mfa_disabled', current.session.id);
      await this.audit.record(tx, {
        action: 'auth.mfa.disabled',
        actor: actorOf(current),
        client,
        metadata: { revokedSessions: revoked },
      });
    });
  }

  async regenerateRecoveryCodes(
    current: ValidSession,
    password: string,
    code: string,
    client: ClientContext,
  ): Promise<RecoveryCodesResponse> {
    await this.requirePassword(current, password);
    return this.prisma.$transaction(async (tx) => {
      await this.requireCode(tx, current, code);
      const recoveryCodes = await this.mfa.replaceRecoveryCodes(tx, current.user.id);
      await this.audit.record(tx, { action: 'auth.mfa.recovery_codes_regenerated', actor: actorOf(current), client });
      return { recoveryCodes };
    });
  }

  private async requirePassword(current: ValidSession, password: string): Promise<void> {
    if (!(await this.passwords.verify(current.user.passwordHash, password))) {
      throw new UnauthorizedException('invalid_password');
    }
  }

  private async requireCode(tx: Db, current: ValidSession, code: string): Promise<void> {
    if (!(await this.mfa.verifyCode(tx, current.user.id, code))) throw new UnauthorizedException('invalid_code');
  }
}
