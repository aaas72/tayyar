import { z } from 'zod';

export const SSH_KEY_PATHS = { keys: '/api/v1/user/ssh-keys' } as const;

/** Most keys one account may hold. */
export const SSH_KEY_MAX_PER_USER = 50;

/** A public key as pasted from id_ed25519.pub; the API parses and validates it (ADR-040). */
export const AddSshKeyRequestSchema = z.strictObject({
  title: z.string().trim().min(1).max(100),
  key: z.string().trim().min(1).max(16384),
});
export type AddSshKeyRequest = z.infer<typeof AddSshKeyRequestSchema>;

export const SshKeySchema = z.object({
  id: z.uuid(),
  title: z.string(),
  keyType: z.string(),
  /** RSA modulus or ECDSA curve size; null for Ed25519 */
  bits: z.number().int().nullable(),
  /** SHA256:… as `ssh-keygen -l` prints it */
  fingerprint: z.string(),
  lastUsedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
});
export type SshKey = z.infer<typeof SshKeySchema>;
