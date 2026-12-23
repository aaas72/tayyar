import { createHash } from 'node:crypto';

/** Key types accepted for Git over SSH (ADR-040); DSA and unknown types are refused. */
export const SSH_KEY_TYPES = [
  'ssh-ed25519',
  'ecdsa-sha2-nistp256',
  'ecdsa-sha2-nistp384',
  'ecdsa-sha2-nistp521',
  'sk-ssh-ed25519@openssh.com',
  'sk-ecdsa-sha2-nistp256@openssh.com',
  'ssh-rsa',
] as const;
export type SshKeyType = (typeof SSH_KEY_TYPES)[number];

export const RSA_MIN_BITS = 2048;
const RSA_MAX_BITS = 16384;
export const SSH_KEY_MAX_LENGTH = 16384;

const CURVES: Record<string, { name: string; point: number; bits: number }> = {
  'ecdsa-sha2-nistp256': { name: 'nistp256', point: 65, bits: 256 },
  'ecdsa-sha2-nistp384': { name: 'nistp384', point: 97, bits: 384 },
  'ecdsa-sha2-nistp521': { name: 'nistp521', point: 133, bits: 521 },
  'sk-ecdsa-sha2-nistp256@openssh.com': { name: 'nistp256', point: 65, bits: 256 },
};

export interface ParsedSshKey {
  type: SshKeyType;
  /** "<type> <base64>", the canonical stored form */
  publicKey: string;
  /** as `ssh-keygen -l -E sha256` prints it */
  fingerprint: string;
  bits: number | null;
  comment: string;
}

export type SshKeyProblem = 'malformed' | 'unsupported_type' | 'rsa_too_short';

export class SshKeyError extends Error {
  constructor(readonly problem: SshKeyProblem) {
    super(problem);
  }
}

/** Reads RFC 4251 `string` / `mpint` fields from a key blob. */
class Reader {
  private offset = 0;
  constructor(private readonly buf: Buffer) {}

  bytes(): Buffer {
    if (this.offset + 4 > this.buf.length) throw new SshKeyError('malformed');
    const length = this.buf.readUInt32BE(this.offset);
    this.offset += 4;
    if (length > this.buf.length - this.offset) throw new SshKeyError('malformed');
    const out = this.buf.subarray(this.offset, this.offset + length);
    this.offset += length;
    return out;
  }

  text(): string {
    return this.bytes().toString('latin1');
  }

  get done(): boolean {
    return this.offset === this.buf.length;
  }
}

/** Bit length of an unsigned big-endian integer (an RSA modulus mpint). */
function bitLength(mpint: Buffer): number {
  let i = 0;
  while (i < mpint.length && mpint[i] === 0) i++;
  if (i === mpint.length) return 0;
  return (mpint.length - i - 1) * 8 + (32 - Math.clz32(mpint[i]!));
}

/**
 * Parses one OpenSSH public key line (`<type> <base64> [comment]`), as in
 * id_ed25519.pub. Options (`command=…`) and multiple lines are refused. The
 * type inside the blob must match the declared one; the blob must be fully
 * consumed. Throws SshKeyError.
 */
export function parseSshPublicKey(input: string): ParsedSshKey {
  const line = input.trim();
  if (line.length === 0 || line.length > SSH_KEY_MAX_LENGTH || /[\r\n\0]/.test(line)) throw new SshKeyError('malformed');
  const match = /^(\S+)\s+([A-Za-z0-9+/]+={0,2})(?:\s+(.*))?$/.exec(line);
  if (!match) throw new SshKeyError('malformed');
  const [, declared, base64, comment = ''] = match as unknown as [string, string, string, string?];
  if (!(SSH_KEY_TYPES as readonly string[]).includes(declared)) throw new SshKeyError('unsupported_type');
  const type = declared as SshKeyType;
  const blob = Buffer.from(base64, 'base64');
  // Re-encoding must give the same text: no stray characters were skipped.
  if (blob.toString('base64') !== base64) throw new SshKeyError('malformed');

  const reader = new Reader(blob);
  if (reader.text() !== type) throw new SshKeyError('malformed');
  let bits: number | null = null;
  if (type === 'ssh-ed25519' || type === 'sk-ssh-ed25519@openssh.com') {
    if (reader.bytes().length !== 32) throw new SshKeyError('malformed');
  } else if (type === 'ssh-rsa') {
    const exponent = reader.bytes();
    bits = bitLength(reader.bytes());
    if (exponent.length === 0 || exponent.length > 8) throw new SshKeyError('malformed');
    if (bits > RSA_MAX_BITS) throw new SshKeyError('malformed');
    if (bits < RSA_MIN_BITS) throw new SshKeyError('rsa_too_short');
  } else {
    const curve = CURVES[type]!;
    if (reader.text() !== curve.name) throw new SshKeyError('malformed');
    const point = reader.bytes();
    if (point.length !== curve.point || point[0] !== 0x04) throw new SshKeyError('malformed');
    bits = curve.bits;
  }
  if (type.startsWith('sk-') && reader.text().length === 0) throw new SshKeyError('malformed');
  if (!reader.done) throw new SshKeyError('malformed');

  return {
    type,
    publicKey: `${type} ${base64}`,
    fingerprint: `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`,
    bits,
    comment: comment.trim().slice(0, 200),
  };
}
