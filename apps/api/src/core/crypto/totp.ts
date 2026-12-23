import { createHmac } from 'node:crypto';
import { safeEqual } from './tokens.js';

/** RFC 6238 parameters (SECURITY_ARCHITECTURE §5.2). */
export const TOTP_PERIOD_SECONDS = 30;
export const TOTP_DIGITS = 6;
/** Accepted clock drift: one step before and after. */
export const TOTP_WINDOW = 1;

/** RFC 4226 HOTP with HMAC-SHA1 and dynamic truncation. */
export function hotp(secret: Buffer, counter: bigint, digits = TOTP_DIGITS): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(counter);
  const mac = createHmac('sha1', secret).update(message).digest();
  const offset = mac[mac.length - 1]! & 0x0f;
  const binary =
    ((mac[offset]! & 0x7f) << 24) |
    (mac[offset + 1]! << 16) |
    (mac[offset + 2]! << 8) |
    mac[offset + 3]!;
  return (binary % 10 ** digits).toString().padStart(digits, '0');
}

export function totpStep(nowMs: number): bigint {
  return BigInt(Math.floor(nowMs / 1000 / TOTP_PERIOD_SECONDS));
}

/**
 * Returns the time step the code matches within ±window, or null. The caller
 * must reject steps <= the last used step (replay protection).
 */
export function verifyTotp(secret: Buffer, code: string, nowMs: number, window = TOTP_WINDOW): bigint | null {
  if (!/^\d{6}$/.test(code)) return null;
  const current = totpStep(nowMs);
  // Check every candidate to keep the timing independent of which one matches.
  let matched: bigint | null = null;
  for (let delta = -window; delta <= window; delta++) {
    const step = current + BigInt(delta);
    if (safeEqual(hotp(secret, step), code) && matched === null) matched = step;
  }
  return matched;
}

/** otpauth:// URI for authenticator apps (shown as QR and as text). */
export function otpauthUri(issuer: string, account: string, base32Secret: string): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  const params = new URLSearchParams({
    secret: base32Secret,
    issuer,
    algorithm: 'SHA1',
    digits: String(TOTP_DIGITS),
    period: String(TOTP_PERIOD_SECONDS),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}
