import { ConflictException, Inject, Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import { decrypt, encrypt } from '../../core/crypto/aes-gcm.js';
import { base32Encode } from '../../core/crypto/base32.js';
import { sha256 } from '../../core/crypto/tokens.js';
import { otpauthUri, verifyTotp } from '../../core/crypto/totp.js';
import type { Db } from '../../core/prisma/prisma.service.js';
import type { SystemRole } from '../../generated/prisma/client.js';

export const TOTP_ISSUER = 'Tayyar';

/** SECURITY §5.2: these roles see every repository, so MFA is mandatory (unless MFA_ENFORCE=false, ADR-052). */
export const MFA_REQUIRED_ROLES: ReadonlySet<SystemRole> = new Set(['ADMIN', 'AUDITOR']);
export const RECOVERY_CODE_COUNT = 10;

/** AAD binds a ciphertext to its user: a secret copied to another row fails. */
const aad = (userId: string) => `tayyar-mfa-totp:${userId}`;

type MfaKeys = Pick<AppConfig, 'MFA_ENCRYPTION_KEY' | 'MFA_ENCRYPTION_KEY_ID' | 'MFA_PREVIOUS_ENCRYPTION_KEY' | 'MFA_PREVIOUS_ENCRYPTION_KEY_ID'>;

export class UnknownMfaKeyError extends Error {}

/** Decrypts a stored TOTP secret with the current or the previous key (rotation). */
export function decryptMfaSecret(config: MfaKeys, factor: { userId: string; keyId: string; secretEncrypted: Uint8Array }): Buffer {
  const key =
    factor.keyId === config.MFA_ENCRYPTION_KEY_ID
      ? config.MFA_ENCRYPTION_KEY
      : factor.keyId === config.MFA_PREVIOUS_ENCRYPTION_KEY_ID
        ? config.MFA_PREVIOUS_ENCRYPTION_KEY
        : undefined;
  // Only the id goes into the message, never key material.
  if (!key) throw new UnknownMfaKeyError(`MFA secret encrypted with unknown key id ${factor.keyId}`);
  return decrypt(Buffer.from(factor.secretEncrypted), key, aad(factor.userId));
}

/** Encrypts a TOTP secret with the current key. */
export function encryptMfaSecret(config: MfaKeys, userId: string, secret: Buffer): { secretEncrypted: Uint8Array<ArrayBuffer>; keyId: string } {
  return { secretEncrypted: new Uint8Array(encrypt(secret, config.MFA_ENCRYPTION_KEY, aad(userId))), keyId: config.MFA_ENCRYPTION_KEY_ID };
}

/** Normalised form (upper case, no separators) is what gets hashed. */
export function normaliseRecoveryCode(code: string): string {
  return code.toUpperCase().replace(/[\s-]/g, '');
}

/** 80 random bits as 16 base32 characters, shown as XXXX-XXXX-XXXX-XXXX. */
export function generateRecoveryCode(): string {
  return base32Encode(randomBytes(10)).match(/.{4}/g)!.join('-');
}

/**
 * TOTP factor and recovery codes (SECURITY_ARCHITECTURE §5.2). All methods
 * take the caller's transaction client.
 */
@Injectable()
export class MfaService {
  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Is two-step verification switched on at all (MFA_ENABLED, ADR-061)? */
  get active(): boolean {
    return this.config.MFA_ENABLED;
  }

  /** Must this role have MFA? False for every role when MFA is off or MFA_ENFORCE=false (development only). */
  requiredFor(role: SystemRole): boolean {
    return this.active && this.config.MFA_ENFORCE && MFA_REQUIRED_ROLES.has(role);
  }

  /** Does the user's login ask for a code? Never while MFA is off; the factor is kept for when it comes back. */
  async isEnabled(db: Db, userId: string): Promise<boolean> {
    if (!this.active) return false;
    const factor = await db.mfaFactor.findUnique({ where: { userId }, select: { confirmedAt: true } });
    return factor?.confirmedAt != null;
  }

  /**
   * Starts (or restarts) enrollment with a fresh 160-bit secret. Refused if
   * a confirmed factor exists: it must be disabled or reset first.
   */
  async beginEnrollment(db: Db, user: { id: string; username: string }): Promise<{ secret: string; otpauthUri: string }> {
    const existing = await db.mfaFactor.findUnique({ where: { userId: user.id }, select: { confirmedAt: true } });
    if (existing?.confirmedAt) throw new ConflictException('mfa_already_enabled');
    const secret = randomBytes(20);
    const data = {
      ...encryptMfaSecret(this.config, user.id, secret),
      lastUsedStep: null,
      createdAt: this.clock.now(),
    };
    await db.mfaFactor.upsert({ where: { userId: user.id }, create: { userId: user.id, ...data }, update: data });
    const encoded = base32Encode(secret);
    return { secret: encoded, otpauthUri: otpauthUri(TOTP_ISSUER, user.username, encoded) };
  }

  /**
   * Checks a TOTP code against the user's factor (confirmed, or pending when
   * `pending` is set). A code is accepted only for a time step later than the
   * last accepted one, recorded atomically: the same code, or an older one,
   * cannot be used twice, even by two parallel requests.
   */
  async verifyCode(db: Db, userId: string, code: string, opts: { pending?: boolean } = {}): Promise<boolean> {
    const factor = await db.mfaFactor.findUnique({ where: { userId } });
    if (!factor) return false;
    if (opts.pending ? factor.confirmedAt !== null : factor.confirmedAt === null) return false;
    const secret = decryptMfaSecret(this.config, factor);
    const step = verifyTotp(secret, code, this.clock.now().getTime());
    if (step === null) return false;
    // A secret still under the previous key moves to the current one here.
    const rekey = factor.keyId === this.config.MFA_ENCRYPTION_KEY_ID ? {} : encryptMfaSecret(this.config, userId, secret);
    const { count } = await db.mfaFactor.updateMany({
      where: { id: factor.id, OR: [{ lastUsedStep: null }, { lastUsedStep: { lt: step } }] },
      data: { lastUsedStep: step, ...rekey },
    });
    return count === 1;
  }

  /** Confirms a pending factor and returns the first recovery codes. */
  async confirm(db: Db, userId: string): Promise<string[]> {
    await db.mfaFactor.update({ where: { userId }, data: { confirmedAt: this.clock.now() } });
    return this.replaceRecoveryCodes(db, userId);
  }

  /** New set of codes; every earlier code stops working. Plain codes are returned once. */
  async replaceRecoveryCodes(db: Db, userId: string): Promise<string[]> {
    await db.recoveryCode.deleteMany({ where: { userId } });
    const codes = Array.from({ length: RECOVERY_CODE_COUNT }, generateRecoveryCode);
    const now = this.clock.now();
    await db.recoveryCode.createMany({
      data: codes.map((code) => ({ userId, codeHash: sha256(normaliseRecoveryCode(code)), createdAt: now })),
    });
    return codes;
  }

  /** Atomic single use: only one request can flip used_at from NULL. */
  async consumeRecoveryCode(db: Db, userId: string, code: string): Promise<{ remaining: number } | null> {
    const { count } = await db.recoveryCode.updateMany({
      where: { userId, codeHash: sha256(normaliseRecoveryCode(code)), usedAt: null },
      data: { usedAt: this.clock.now() },
    });
    if (count !== 1) return null;
    const remaining = await db.recoveryCode.count({ where: { userId, usedAt: null } });
    return { remaining };
  }

  /** Removes the factor and all recovery codes (disable, admin reset). */
  async remove(db: Db, userId: string): Promise<boolean> {
    await db.recoveryCode.deleteMany({ where: { userId } });
    const { count } = await db.mfaFactor.deleteMany({ where: { userId } });
    return count > 0;
  }
}
