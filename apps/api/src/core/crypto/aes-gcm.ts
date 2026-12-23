import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const IV_LENGTH = 12;
const TAG_LENGTH = 16;

/**
 * AES-256-GCM. Output layout: iv (12) || ciphertext || tag (16). `aad` binds
 * the ciphertext to its context (e.g. the user id), so a secret copied to
 * another row does not decrypt.
 */
export function encrypt(plaintext: Buffer, key: Buffer, aad: string): Buffer {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_LENGTH });
  cipher.setAAD(Buffer.from(aad));
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([iv, body, cipher.getAuthTag()]);
}

/** Throws if the data was modified, the key is wrong or the AAD differs. */
export function decrypt(data: Buffer, key: Buffer, aad: string): Buffer {
  if (data.length < IV_LENGTH + TAG_LENGTH) throw new Error('ciphertext too short');
  const iv = data.subarray(0, IV_LENGTH);
  const tag = data.subarray(data.length - TAG_LENGTH);
  const body = data.subarray(IV_LENGTH, data.length - TAG_LENGTH);
  const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_LENGTH });
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]);
}
