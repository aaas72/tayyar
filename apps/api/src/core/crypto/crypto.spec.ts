import { randomBytes } from 'node:crypto';
import { decrypt, encrypt } from './aes-gcm.js';
import { PAT_LENGTH, generatePat, isWellFormedPat } from './pat-format.js';
import { base32Decode, base32Encode } from './base32.js';
import { generateToken, hmacBase64Url, safeEqual, sha256 } from './tokens.js';
import { hotp, otpauthUri, totpStep, verifyTotp } from './totp.js';

describe('tokens', () => {
  it('generates 256-bit base64url tokens that do not repeat', () => {
    const tokens = new Set(Array.from({ length: 1000 }, () => generateToken()));
    expect(tokens.size).toBe(1000);
    for (const t of tokens) expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('sha256 matches a known vector', () => {
    expect(Buffer.from(sha256('abc')).toString('hex')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('hmac differs from the plain hash of the same key', () => {
    expect(hmacBase64Url('token', 'tayyar-csrf-v1')).not.toBe(Buffer.from(sha256('token')).toString('base64url'));
  });

  it('safeEqual compares content and length', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });
});

describe('aes-256-gcm', () => {
  const key = randomBytes(32);

  it('round-trips with the same key and AAD', () => {
    const data = encrypt(Buffer.from('secret'), key, 'user-1');
    expect(decrypt(data, key, 'user-1').toString()).toBe('secret');
  });

  it('uses a fresh IV for every encryption', () => {
    expect(encrypt(Buffer.from('x'), key, 'a').equals(encrypt(Buffer.from('x'), key, 'a'))).toBe(false);
  });

  it('rejects a wrong key, a different AAD and tampered data', () => {
    const data = encrypt(Buffer.from('secret'), key, 'user-1');
    expect(() => decrypt(data, randomBytes(32), 'user-1')).toThrow();
    expect(() => decrypt(data, key, 'user-2')).toThrow();
    const tampered = Buffer.from(data);
    tampered[14] = tampered[14]! ^ 1;
    expect(() => decrypt(tampered, key, 'user-1')).toThrow();
    expect(() => decrypt(Buffer.alloc(10), key, 'user-1')).toThrow();
  });
});

describe('base32', () => {
  it('matches RFC 4648 vectors (without padding)', () => {
    const vectors: [string, string][] = [
      ['', ''],
      ['f', 'MY'],
      ['fo', 'MZXQ'],
      ['foo', 'MZXW6'],
      ['foob', 'MZXW6YQ'],
      ['fooba', 'MZXW6YTB'],
      ['foobar', 'MZXW6YTBOI'],
    ];
    for (const [plain, encoded] of vectors) {
      expect(base32Encode(Buffer.from(plain))).toBe(encoded);
      expect(base32Decode(encoded).toString()).toBe(plain);
    }
  });

  it('decodes lower case, spaces and padding; rejects other characters', () => {
    expect(base32Decode('mzxw 6ytb oi==').toString()).toBe('foobar');
    expect(() => base32Decode('MZXW1')).toThrow();
  });

  it('round-trips random data', () => {
    const data = randomBytes(20);
    expect(base32Decode(base32Encode(data)).equals(data)).toBe(true);
  });
});

describe('totp (RFC 6238 SHA-1 vectors)', () => {
  const secret = Buffer.from('12345678901234567890');
  // RFC 6238 Appendix B, 8-digit values; the 6-digit code is the last 6 digits.
  const vectors: [number, string][] = [
    [59, '94287082'],
    [1111111109, '07081804'],
    [1111111111, '14050471'],
    [1234567890, '89005924'],
    [2000000000, '69279037'],
    [20000000000, '65353130'],
  ];

  it.each(vectors)('t=%i -> %s', (seconds, expected) => {
    const step = totpStep(seconds * 1000);
    expect(hotp(secret, step, 8)).toBe(expected);
    expect(hotp(secret, step)).toBe(expected.slice(-6));
  });

  it('accepts the current, previous and next step only', () => {
    const now = 1111111111 * 1000;
    const step = totpStep(now);
    expect(verifyTotp(secret, hotp(secret, step), now)).toBe(step);
    expect(verifyTotp(secret, hotp(secret, step - 1n), now)).toBe(step - 1n);
    expect(verifyTotp(secret, hotp(secret, step + 1n), now)).toBe(step + 1n);
    expect(verifyTotp(secret, hotp(secret, step - 2n), now)).toBeNull();
    expect(verifyTotp(secret, hotp(secret, step + 2n), now)).toBeNull();
  });

  it('rejects malformed codes', () => {
    for (const code of ['', '12345', '1234567', 'abcdef', '12 456']) {
      expect(verifyTotp(secret, code, Date.now())).toBeNull();
    }
  });

  it('builds an otpauth URI', () => {
    expect(otpauthUri('Tayyar', 'ali', 'JBSWY3DP')).toBe(
      'otpauth://totp/Tayyar%3Aali?secret=JBSWY3DP&issuer=Tayyar&algorithm=SHA1&digits=6&period=30',
    );
  });
});

describe('PAT format', () => {
  it('tyrp_ + 43 base62 + 6 base62 checksum, unique', () => {
    const tokens = new Set(Array.from({ length: 500 }, generatePat));
    expect(tokens.size).toBe(500);
    for (const token of tokens) {
      expect(token).toMatch(/^tyrp_[0-9A-Za-z]{49}$/);
      expect(token).toHaveLength(PAT_LENGTH);
      expect(isWellFormedPat(token)).toBe(true);
    }
  });

  it('rejects typos, wrong prefixes and garbage via the checksum', () => {
    const token = generatePat();
    const flipped = token.slice(0, 10) + (token[10] === 'a' ? 'b' : 'a') + token.slice(11);
    expect(isWellFormedPat(flipped)).toBe(false);
    expect(isWellFormedPat(`ghp_${token.slice(5)}`)).toBe(false);
    expect(isWellFormedPat(token.slice(0, -1))).toBe(false);
    expect(isWellFormedPat('tyrp_' + '!'.repeat(49))).toBe(false);
  });
});
