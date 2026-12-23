import { hkdfSync } from 'node:crypto';
import { decrypt, encrypt } from '../../core/crypto/aes-gcm.js';
import type { AppConfig } from '../../core/config/env.js';

/**
 * CI secrets at rest (ADR-060 §8): AES-256-GCM under a key derived from the
 * MFA key with HKDF and an own label, bound to repository and name (a value
 * copied to another row does not decrypt). Versioned by the MFA key id, so
 * rotation works like TOTP secrets (MFA_PREVIOUS_ENCRYPTION_KEY, mfa-rekey).
 */
const INFO = 'tayyar ci_secret v1';

const keyFrom = (material: Buffer): Buffer => Buffer.from(hkdfSync('sha256', material, Buffer.alloc(0), INFO, 32));
const aad = (repositoryId: string, name: string): string => `ci_secret:${repositoryId}:${name}`;

export type CiKeyConfig = Pick<AppConfig, 'MFA_ENCRYPTION_KEY' | 'MFA_ENCRYPTION_KEY_ID' | 'MFA_PREVIOUS_ENCRYPTION_KEY' | 'MFA_PREVIOUS_ENCRYPTION_KEY_ID'>;

export function encryptCiSecret(config: CiKeyConfig, repositoryId: string, name: string, value: string): { ciphertext: Uint8Array<ArrayBuffer>; keyId: string } {
  const sealed = encrypt(Buffer.from(value, 'utf8'), keyFrom(config.MFA_ENCRYPTION_KEY), aad(repositoryId, name));
  return { ciphertext: new Uint8Array(sealed), keyId: config.MFA_ENCRYPTION_KEY_ID };
}

/** Throws when the row is under a key id this process does not hold. */
export function decryptCiSecret(config: CiKeyConfig, row: { repositoryId: string; name: string; ciphertext: Uint8Array; keyId: string }): string {
  let material: Buffer | undefined;
  if (row.keyId === config.MFA_ENCRYPTION_KEY_ID) material = config.MFA_ENCRYPTION_KEY;
  else if (row.keyId === config.MFA_PREVIOUS_ENCRYPTION_KEY_ID) material = config.MFA_PREVIOUS_ENCRYPTION_KEY;
  if (!material) throw new Error(`no key for CI secret key id ${row.keyId}`);
  return decrypt(Buffer.from(row.ciphertext), keyFrom(material), aad(row.repositoryId, row.name)).toString('utf8');
}
