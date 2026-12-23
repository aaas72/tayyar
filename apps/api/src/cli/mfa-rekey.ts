/**
 * MFA key rotation, last step (SECURITY_ARCHITECTURE §10, INSTALL.md §8):
 * re-encrypts every TOTP secret and every CI secret (ADR-060 §8) that is
 * not yet under the current key.
 *
 *   node dist/cli/mfa-rekey.js                (docker compose run --rm mfa-rekey)
 *
 * Needs the current key and MFA_PREVIOUS_ENCRYPTION_KEY(_ID). Exit 0 when no
 * secret is left under another key: the previous key can then be removed.
 * Exit 1 when some secret is under a key id that is neither (it cannot be read).
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { EnvValidationError, loadConfig, type AppConfig } from '../core/config/env.js';
import { loadRootEnv } from '../core/config/load-env.js';
import { ADVISORY_LOCKS } from '../core/locks/advisory-locks.js';
import type { Db } from '../core/prisma/prisma.service.js';
import { PrismaClient } from '../generated/prisma/client.js';
import { AuditService } from '../modules/audit/audit.service.js';
import { decryptMfaSecret, encryptMfaSecret } from '../modules/auth/mfa.service.js';
import { decryptCiSecret, encryptCiSecret } from '../modules/ci/ci-secret-crypto.js';

export interface RekeyResult {
  rekeyed: number;
  /** of which CI secrets */
  ciSecrets: number;
  /** key id → number of secrets under a key this process does not hold */
  unknown: Record<string, number>;
}

/** Re-encrypts on the given (transaction) client; serialised by an advisory lock. */
export async function rekeyMfaFactors(db: Db, config: AppConfig): Promise<RekeyResult> {
  await db.$executeRaw`SELECT pg_advisory_xact_lock(${ADVISORY_LOCKS.mfaRekey})`;
  const stale = await db.mfaFactor.findMany({
    where: { keyId: { not: config.MFA_ENCRYPTION_KEY_ID } },
    select: { id: true, userId: true, keyId: true, secretEncrypted: true },
  });
  const result: RekeyResult = { rekeyed: 0, ciSecrets: 0, unknown: {} };
  for (const factor of stale) {
    if (factor.keyId !== config.MFA_PREVIOUS_ENCRYPTION_KEY_ID) {
      result.unknown[factor.keyId] = (result.unknown[factor.keyId] ?? 0) + 1;
      continue;
    }
    const secret = decryptMfaSecret(config, factor);
    // keyId in the filter: a secret re-keyed by a login meanwhile is left alone.
    const { count } = await db.mfaFactor.updateMany({
      where: { id: factor.id, keyId: factor.keyId },
      data: encryptMfaSecret(config, factor.userId, secret),
    });
    result.rekeyed += count;
  }
  const staleCi = await db.ciSecret.findMany({
    where: { keyId: { not: config.MFA_ENCRYPTION_KEY_ID } },
    select: { id: true, repositoryId: true, name: true, keyId: true, ciphertext: true },
  });
  for (const row of staleCi) {
    if (row.keyId !== config.MFA_PREVIOUS_ENCRYPTION_KEY_ID) {
      result.unknown[row.keyId] = (result.unknown[row.keyId] ?? 0) + 1;
      continue;
    }
    const value = decryptCiSecret(config, row);
    // keyId in the filter: a secret replaced by a user meanwhile is left alone.
    const { count } = await db.ciSecret.updateMany({
      where: { id: row.id, keyId: row.keyId },
      data: encryptCiSecret(config, row.repositoryId, row.name, value),
    });
    result.rekeyed += count;
    result.ciSecrets += count;
  }
  if (result.rekeyed > 0) {
    await new AuditService().record(db, {
      action: 'system.mfa.rekeyed',
      actor: { type: 'SYSTEM' },
      metadata: { count: result.rekeyed, ciValues: result.ciSecrets, fromKeyId: config.MFA_PREVIOUS_ENCRYPTION_KEY_ID ?? '', toKeyId: config.MFA_ENCRYPTION_KEY_ID },
    });
  }
  return result;
}

export async function main(argv: string[], out: (line: string) => void): Promise<number> {
  if (argv.length > 0) {
    out('usage: mfa-rekey');
    return 2;
  }
  let config: AppConfig;
  try {
    loadRootEnv();
    config = loadConfig();
  } catch (error) {
    if (error instanceof EnvValidationError) {
      out(`mfa-rekey: ${error.message}`);
      return 2;
    }
    throw error;
  }
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: config.DATABASE_URL }) });
  try {
    const result = await prisma.$transaction((tx) => rekeyMfaFactors(tx, config), { timeout: 120_000 });
    out(`mfa-rekey: ${result.rekeyed} secret(s) moved to key ${config.MFA_ENCRYPTION_KEY_ID}`);
    const unknown = Object.entries(result.unknown);
    if (unknown.length === 0) {
      out('mfa-rekey: no secret left under another key; the previous key can be removed');
      return 0;
    }
    out(`mfa-rekey: secrets under unknown key ids (cannot be read): ${unknown.map(([id, n]) => `${id}=${n}`).join(', ')}`);
    return 1;
  } finally {
    await prisma.$disconnect();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  process.exitCode = await main(process.argv.slice(2), (line) => process.stdout.write(`${line}\n`));
}
