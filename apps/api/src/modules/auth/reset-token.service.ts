import { Inject, Injectable } from '@nestjs/common';
import type { ResetTokenPurpose } from '../../generated/prisma/client.js';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import { generateToken, sha256 } from '../../core/crypto/tokens.js';
import type { Db } from '../../core/prisma/prisma.service.js';

/** ADR-031: admin-issued, single use, 24 hours, only the hash is stored. */
export const RESET_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

/** Web page that completes activation / reset (P2-15). */
export const SETUP_PASSWORD_PATH = '/setup-password';

@Injectable()
export class ResetTokenService {
  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /**
   * Issues a new link and revokes every earlier unused token of the user, so
   * only the newest link works. The raw token is only in the returned URL
   * (fragment: not sent to servers, not in logs or Referer).
   */
  async issue(
    db: Db,
    userId: string,
    purpose: ResetTokenPurpose,
    createdById: string | null,
    ttlMs = RESET_TOKEN_TTL_MS,
  ): Promise<{ tokenId: string; purpose: ResetTokenPurpose; url: string; expiresAt: string }> {
    const now = this.clock.now();
    await db.passwordResetToken.updateMany({
      where: { userId, usedAt: null, revokedAt: null },
      data: { revokedAt: now },
    });
    const token = generateToken();
    const expiresAt = new Date(now.getTime() + ttlMs);
    const row = await db.passwordResetToken.create({
      data: { userId, tokenHash: sha256(token), purpose, createdById, expiresAt, createdAt: now },
    });
    const url = `${this.config.APP_ORIGINS[0]}${SETUP_PASSWORD_PATH}#token=${token}`;
    return { tokenId: row.id, purpose, url, expiresAt: expiresAt.toISOString() };
  }

  /**
   * Atomically marks a token used. Returns the row only if it was unused,
   * not revoked and not expired at this moment; a second use gets null.
   */
  async consume(db: Db, token: string): Promise<{ id: string; userId: string; purpose: ResetTokenPurpose } | null> {
    if (token.length > 128) return null;
    const now = this.clock.now();
    const tokenHash = sha256(token);
    const { count } = await db.passwordResetToken.updateMany({
      where: { tokenHash, usedAt: null, revokedAt: null, expiresAt: { gt: now } },
      data: { usedAt: now },
    });
    if (count !== 1) return null;
    return db.passwordResetToken.findUniqueOrThrow({
      where: { tokenHash },
      select: { id: true, userId: true, purpose: true },
    });
  }
}
