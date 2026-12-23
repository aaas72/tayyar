import { randomBytes } from 'node:crypto';
import { crc32 } from 'node:zlib';

/**
 * PAT format (SECURITY_ARCHITECTURE §5.4): `tyrp_` + 32 random bytes in
 * base62 (43 chars) + CRC32 checksum in base62 (6 chars). The prefix lets
 * secret scanners recognise leaked tokens; the checksum lets them (and us)
 * reject typos and random strings without a database lookup.
 */
export const PAT_PREFIX = 'tyrp_';
const BODY_LENGTH = 43;
const CHECKSUM_LENGTH = 6;
export const PAT_LENGTH = PAT_PREFIX.length + BODY_LENGTH + CHECKSUM_LENGTH;
/** Shown in listings so users can tell tokens apart (prefix + 8 chars). */
export const PAT_DISPLAY_LENGTH = PAT_PREFIX.length + 8;

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

function base62(value: bigint, length: number): string {
  let out = '';
  let v = value;
  while (v > 0n) {
    out = ALPHABET[Number(v % 62n)] + out;
    v /= 62n;
  }
  return out.padStart(length, '0');
}

function checksum(body: string): string {
  return base62(BigInt(crc32(PAT_PREFIX + body)), CHECKSUM_LENGTH);
}

export function generatePat(): string {
  const body = base62(BigInt(`0x${randomBytes(32).toString('hex')}`), BODY_LENGTH);
  return `${PAT_PREFIX}${body}${checksum(body)}`;
}

/** Shape and checksum only; says nothing about validity in the database. */
export function isWellFormedPat(token: string): boolean {
  if (token.length !== PAT_LENGTH || !token.startsWith(PAT_PREFIX)) return false;
  const body = token.slice(PAT_PREFIX.length, PAT_PREFIX.length + BODY_LENGTH);
  if (!/^[0-9A-Za-z]+$/.test(body)) return false;
  return token.slice(PAT_PREFIX.length + BODY_LENGTH) === checksum(body);
}

/**
 * Deploy tokens (ADR-082) have the PAT's shape under their own prefix, so a
 * secret scanner and the Git transport tell the two apart without a lookup.
 */
export const DEPLOY_TOKEN_PREFIX = 'tyrd_';
export const DEPLOY_TOKEN_DISPLAY_LENGTH = DEPLOY_TOKEN_PREFIX.length + 8;

export function generateDeployToken(): string {
  const body = base62(BigInt(`0x${randomBytes(32).toString('hex')}`), BODY_LENGTH);
  return `${DEPLOY_TOKEN_PREFIX}${body}${base62(BigInt(crc32(DEPLOY_TOKEN_PREFIX + body)), CHECKSUM_LENGTH)}`;
}

export function isWellFormedDeployToken(token: string): boolean {
  if (token.length !== DEPLOY_TOKEN_PREFIX.length + BODY_LENGTH + CHECKSUM_LENGTH || !token.startsWith(DEPLOY_TOKEN_PREFIX)) return false;
  const body = token.slice(DEPLOY_TOKEN_PREFIX.length, DEPLOY_TOKEN_PREFIX.length + BODY_LENGTH);
  if (!/^[0-9A-Za-z]+$/.test(body)) return false;
  return token.slice(-CHECKSUM_LENGTH) === base62(BigInt(crc32(DEPLOY_TOKEN_PREFIX + body)), CHECKSUM_LENGTH);
}

