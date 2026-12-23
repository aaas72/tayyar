import { randomBytes } from 'node:crypto';
import { rekeyMfaFactors } from '../src/cli/mfa-rekey.js';
import { systemClock } from '../src/core/clock/clock.js';
import { loadConfig, type AppConfig } from '../src/core/config/env.js';
import { loadRootEnv } from '../src/core/config/load-env.js';
import { hotp, totpStep } from '../src/core/crypto/totp.js';
import type { Db } from '../src/core/prisma/prisma.service.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { decryptMfaSecret, encryptMfaSecret, MfaService, UnknownMfaKeyError } from '../src/modules/auth/mfa.service.js';
import { decryptCiSecret, encryptCiSecret } from '../src/modules/ci/ci-secret-crypto.js';
import { appClient, attempt } from './helpers/db.js';

/**
 * MFA key rotation (SECURITY §10, Phase 10): secrets under the previous key
 * are read, moved to the current key on use and by `mfa-rekey`. Runs in
 * rolled-back transactions: mfa_factors is shared with the other e2e files.
 */
describe('MFA key rotation (e2e)', () => {
  let prisma: PrismaClient;
  let current: AppConfig;
  let rotating: AppConfig;
  let oldOnly: AppConfig;

  beforeAll(() => {
    loadRootEnv();
    current = loadConfig();
    const old = randomBytes(32).toString('base64');
    oldOnly = loadConfig({ ...process.env, MFA_ENCRYPTION_KEY: old, MFA_ENCRYPTION_KEY_FILE: '', MFA_ENCRYPTION_KEY_ID: 'r0' });
    rotating = loadConfig({ ...process.env, MFA_PREVIOUS_ENCRYPTION_KEY: old, MFA_PREVIOUS_ENCRYPTION_KEY_ID: 'r0' });
    prisma = appClient();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  const userWithFactor = async (tx: Db, config: AppConfig, keyId?: string) => {
    const s = randomBytes(4).toString('hex');
    const user = await tx.user.create({ data: { username: `rk-${s}`, email: `rk-${s}@example.invalid`, displayName: 'Rekey', systemRole: 'USER' } });
    const secret = randomBytes(20);
    const enc = encryptMfaSecret(config, user.id, secret);
    await tx.mfaFactor.create({ data: { userId: user.id, ...enc, keyId: keyId ?? enc.keyId, confirmedAt: new Date(), createdAt: new Date() } });
    return { user, secret };
  };
  const factor = (tx: Db, userId: string) => tx.mfaFactor.findUniqueOrThrow({ where: { userId } });

  it('moves secrets under the previous key to the current one, audits it, and leaves unknown key ids alone', async () => {
    const failure = await attempt(prisma, async (tx) => {
      const a = await userWithFactor(tx, oldOnly);
      const b = await userWithFactor(tx, oldOnly);
      const done = await userWithFactor(tx, current);
      const lost = await userWithFactor(tx, oldOnly, 'zz');
      const before = await factor(tx, done.user.id);

      const result = await rekeyMfaFactors(tx, rotating);
      expect(result.rekeyed).toBeGreaterThanOrEqual(2);
      expect(result.unknown.zz).toBeGreaterThanOrEqual(1);

      for (const { user, secret } of [a, b]) {
        const f = await factor(tx, user.id);
        expect(f.keyId).toBe(current.MFA_ENCRYPTION_KEY_ID);
        // Readable with the current key alone: the previous one can go.
        expect(decryptMfaSecret(current, f)).toEqual(secret);
      }
      expect((await factor(tx, done.user.id)).secretEncrypted).toEqual(before.secretEncrypted);
      expect((await factor(tx, lost.user.id)).keyId).toBe('zz');
      expect(() => decryptMfaSecret(rotating, { userId: lost.user.id, keyId: 'zz', secretEncrypted: new Uint8Array(1) })).toThrow(UnknownMfaKeyError);

      const audit = await tx.auditLog.findFirstOrThrow({ where: { action: 'system.mfa.rekeyed' }, orderBy: { seq: 'desc' } });
      expect(audit.metadata).toMatchObject({ fromKeyId: 'r0', toKeyId: current.MFA_ENCRYPTION_KEY_ID });
      expect(JSON.stringify(audit.metadata)).not.toMatch(/[A-Za-z0-9+/]{40,}={0,2}/);

      // A second run has nothing to move from r0.
      expect((await rekeyMfaFactors(tx, rotating)).rekeyed).toBe(0);
    });
    expect(failure).toBeUndefined();
  });

  it('moves CI secrets too (ADR-060 §8); the value reads back with the current key alone', async () => {
    const failure = await attempt(prisma, async (tx) => {
      const { user } = await userWithFactor(tx, current);
      const namespace = await tx.namespace.create({ data: { path: user.username, kind: 'USER', userId: user.id } });
      const repo = await tx.repository.create({ data: { namespaceId: namespace.id, createdById: user.id, slug: 'site', activeSlug: 'site' } });
      const old = await tx.ciSecret.create({ data: { repositoryId: repo.id, name: 'DEPLOY_KEY', updatedById: user.id, ...encryptCiSecret(oldOnly, repo.id, 'DEPLOY_KEY', 'v-old') } });
      const fresh = await tx.ciSecret.create({ data: { repositoryId: repo.id, name: 'OTHER', updatedById: user.id, ...encryptCiSecret(current, repo.id, 'OTHER', 'v-new') } });

      const result = await rekeyMfaFactors(tx, rotating);
      expect(result.ciSecrets).toBeGreaterThanOrEqual(1);
      const moved = await tx.ciSecret.findUniqueOrThrow({ where: { id: old.id } });
      expect(moved.keyId).toBe(current.MFA_ENCRYPTION_KEY_ID);
      expect(decryptCiSecret(current, moved)).toBe('v-old');
      expect((await tx.ciSecret.findUniqueOrThrow({ where: { id: fresh.id } })).ciphertext).toEqual(fresh.ciphertext);
      const audit = await tx.auditLog.findFirstOrThrow({ where: { action: 'system.mfa.rekeyed' }, orderBy: { seq: 'desc' } });
      expect(audit.metadata).toMatchObject({ ciValues: result.ciSecrets });
      expect(JSON.stringify(audit.metadata)).not.toContain('v-old');
    });
    expect(failure).toBeUndefined();
  });

  it('a login with a secret under the previous key succeeds and re-encrypts it; without the previous key it fails closed', async () => {
    const failure = await attempt(prisma, async (tx) => {
      const { user, secret } = await userWithFactor(tx, oldOnly);
      const code = hotp(secret, totpStep(Date.now()));

      await expect(new MfaService(systemClock, current).verifyCode(tx, user.id, code)).rejects.toThrow(UnknownMfaKeyError);

      expect(await new MfaService(systemClock, rotating).verifyCode(tx, user.id, code)).toBe(true);
      const f = await factor(tx, user.id);
      expect(f.keyId).toBe(current.MFA_ENCRYPTION_KEY_ID);
      expect(decryptMfaSecret(current, f)).toEqual(secret);
      // The replay guard still holds after the re-encryption.
      expect(await new MfaService(systemClock, rotating).verifyCode(tx, user.id, code)).toBe(false);
    });
    expect(failure).toBeUndefined();
  });
});
