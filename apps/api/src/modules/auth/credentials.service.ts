import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import type { Db } from '../../core/prisma/prisma.service.js';
import { SessionService, type RevokeReason } from './session.service.js';

/**
 * Ends every credential of a user in the caller's transaction
 * (SECURITY §5.3 "Askıya alma"): sessions and personal access tokens;
 * SSH keys go with deleteSshKeys where the account itself is in doubt
 * (suspension, password reset).
 */
@Injectable()
export class CredentialsService {
  constructor(
    private readonly sessions: SessionService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async revokeAll(db: Db, userId: string, reason: RevokeReason): Promise<{ sessions: number; tokens: number }> {
    const sessions = await this.sessions.revokeAllForUser(db, userId, reason);
    const { count: tokens } = await db.personalAccessToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: this.clock.now() },
    });
    return { sessions, tokens };
  }

  /** Deletes every SSH key of the user; returns their fingerprints for the audit record. */
  async deleteSshKeys(db: Db, userId: string): Promise<string[]> {
    const keys = await db.sshKey.findMany({ where: { userId }, select: { fingerprintSha256: true }, orderBy: { createdAt: 'asc' } });
    if (keys.length > 0) await db.sshKey.deleteMany({ where: { userId } });
    return keys.map((k) => k.fingerprintSha256);
  }
}
