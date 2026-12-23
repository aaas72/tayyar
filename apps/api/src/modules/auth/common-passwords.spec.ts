import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { CommonPasswordList, COMMON_PASSWORDS_FILE } from './common-passwords.js';
import { PasswordPolicyError, PasswordService } from './password.service.js';

const user = { username: 'ayse', email: 'ayse@example.test' };

describe('offline common password list (SECURITY §5.1, ADR-051)', () => {
  const list = new CommonPasswordList();

  it('is the built list: large, normalised, unique, sorted, 6–128 characters (ADR-078)', () => {
    const lines = gunzipSync(readFileSync(COMMON_PASSWORDS_FILE)).toString('utf8').split('\n').filter(Boolean);
    expect(list.size).toBeGreaterThan(160_000);
    expect(lines.length).toBe(list.size);
    expect([...lines].sort()).toEqual(lines);
    // One assertion over all entries (70 000 separate ones took seconds); a failure lists the bad lines.
    const bad = lines.filter((p) => {
      const chars = Array.from(p).length;
      return p !== p.normalize('NFKC').toLowerCase() || chars < 6 || chars > 128;
    });
    expect(bad).toEqual([]);
  });

  it('matches regardless of case and Unicode form', () => {
    for (const p of ['hakonamatata', 'bungalow2000', '987654321987654321']) {
      expect(list.has(p)).toBe(true);
      expect(list.has(p.toUpperCase())).toBe(true);
    }
    expect(list.has('ＢＵＮＧＡＬＯＷ２０００')).toBe(true); // full-width → NFKC
    expect(list.has('bungalow2000 ')).toBe(false);
  });

  it('the policy rejects listed passwords as "common" and accepts a random passphrase', () => {
    const service = new PasswordService();
    for (const p of ['Hakonamatata', 'BUNGALOW2000', '987654321987654321']) {
      expect(() => service.assertPolicy(p, user)).toThrow(PasswordPolicyError);
      try {
        service.assertPolicy(p, user);
      } catch (e) {
        expect((e as PasswordPolicyError).problems).toEqual(['common']);
      }
    }
    expect(() => service.assertPolicy('kumsal-fener-dalga-1907x', user)).not.toThrow();
    // The embedded list still applies, reported once.
    expect(() => service.assertPolicy('Galatasaray1905', user)).toThrow(/common$/);
    // Short common passwords are listed too since the minimum is 6 (ADR-078).
    for (const p of ['123456', 'Qwerty123', 'iloveyou', 'monkey12']) expect(() => service.assertPolicy(p, user)).toThrow(/common$/);
    expect(() => service.assertPolicy('Kv8#rt', user)).not.toThrow();
  });

  it('refuses to start without a usable list', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tayyar-cpl-'));
    try {
      expect(() => new CommonPasswordList(join(dir, 'missing.gz'))).toThrow(/missing or unreadable/);
      writeFileSync(join(dir, 'short.gz'), gzipSync('abcdefghijklmn\n'));
      expect(() => new CommonPasswordList(join(dir, 'short.gz'))).toThrow(/too short/);
      writeFileSync(join(dir, 'plain.gz'), 'not gzip');
      expect(() => new CommonPasswordList(join(dir, 'plain.gz'))).toThrow(/unreadable/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
