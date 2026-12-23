import { BadRequestException, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import type { PasswordChangeRequest, PasswordResetRequest } from '@tayyar/shared';
import type { Session } from '../../generated/prisma/client.js';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import { sha256 } from '../../core/crypto/tokens.js';
import type { ClientContext } from '../../core/http/client-context.js';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { MfaService } from './mfa.service.js';
import { PasswordPolicyError, PasswordService } from './password.service.js';
import { ResetTokenService } from './reset-token.service.js';
import { CredentialsService } from './credentials.service.js';
import { SessionService, type ValidSession } from './session.service.js';

/** One answer for unknown, used, revoked and expired links (no oracle). */
export const INVALID_LINK = 'invalid_or_expired_token';

export function policyError(error: PasswordPolicyError): BadRequestException {
  return new BadRequestException({ message: 'password_policy', problems: error.problems });
}

@Injectable()
export class PasswordFlowService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly sessions: SessionService,
    private readonly resetTokens: ResetTokenService,
    private readonly audit: AuditService,
    private readonly mfa: MfaService,
    private readonly credentials: CredentialsService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /**
   * SECURITY §5.1: current password (and TOTP code if MFA is on) required.
   * Every other session ends and the current one is rotated (A4, A13).
   */
  async change(
    current: ValidSession,
    input: PasswordChangeRequest,
    client: ClientContext,
  ): Promise<{ token: string; session: Session }> {
    const { user } = current;
    // Cheap checks first, so a policy error does not spend a TOTP step.
    try {
      this.passwords.assertPolicy(input.newPassword, user);
    } catch (error) {
      if (error instanceof PasswordPolicyError) throw policyError(error);
      throw error;
    }
    if (!(await this.passwords.verify(user.passwordHash, input.currentPassword))) {
      throw new UnauthorizedException('invalid_password');
    }
    const passwordHash = await this.passwords.hash(input.newPassword);
    return this.prisma.$transaction(async (tx) => {
      if (await this.mfa.isEnabled(tx, user.id)) {
        if (!input.code) throw new UnauthorizedException('mfa_code_required');
        if (!(await this.mfa.verifyCode(tx, user.id, input.code))) throw new UnauthorizedException('invalid_code');
      }
      await tx.user.update({
        where: { id: user.id },
        data: { passwordHash, passwordChangedAt: this.clock.now() },
      });
      const revokedSessions = await this.sessions.revokeAllForUser(tx, user.id, 'password_changed', current.session.id);
      const next = await this.sessions.rotate(tx, current.session, user, 'ACTIVE', client);
      await this.audit.record(tx, {
        action: 'auth.password.changed',
        actor: { type: 'USER', id: user.id, username: user.username },
        client,
        metadata: { revokedSessions },
      });
      return next;
    });
  }

  /**
   * Completes an activation or reset link (ADR-031). The token is consumed
   * atomically, so it works exactly once even under concurrent requests;
   * every session of the user ends. The user then signs in normally (MFA
   * included), so a leaked link alone never yields a session.
   */
  async completeReset(input: PasswordResetRequest, client: ClientContext): Promise<void> {
    // Read-only lookup first, so a policy violation does not burn the link.
    const pending = await this.prisma.passwordResetToken.findUnique({
      where: { tokenHash: sha256(input.token) },
      include: { user: { select: { id: true, username: true, email: true, status: true } } },
    });
    const now = this.clock.now();
    if (
      !pending ||
      pending.usedAt ||
      pending.revokedAt ||
      pending.expiresAt <= now ||
      pending.user.status !== 'ACTIVE'
    ) {
      throw new BadRequestException(INVALID_LINK);
    }
    try {
      this.passwords.assertPolicy(input.newPassword, pending.user);
    } catch (error) {
      if (error instanceof PasswordPolicyError) throw policyError(error);
      throw error;
    }
    const passwordHash = await this.passwords.hash(input.newPassword);

    await this.prisma.$transaction(async (tx) => {
      const used = await this.resetTokens.consume(tx, input.token);
      if (!used) throw new BadRequestException(INVALID_LINK); // lost a race
      await tx.user.update({
        where: { id: used.userId },
        data: { passwordHash, passwordChangedAt: now, failedLoginCount: 0, lockedUntil: null },
      });
      // A reset is how an account gets back from whoever took it: what they may have
      // added (tokens, SSH keys) goes too (security review 2026-12, W3). A change with
      // the current password keeps them, so automation does not break.
      const revoked = await this.credentials.revokeAll(tx, used.userId, 'password_reset');
      const deletedSshKeys = await this.credentials.deleteSshKeys(tx, used.userId);
      await this.audit.record(tx, {
        action: 'auth.password.reset',
        actor: { type: 'USER', id: used.userId, username: pending.user.username },
        target: { type: 'user', id: used.userId },
        client,
        metadata: { purpose: used.purpose, revokedSessions: revoked.sessions, revokedPats: revoked.tokens, deletedSshKeys },
      });
    });
  }
}
