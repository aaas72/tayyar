import { describe, expect, it } from 'vitest';
import { DisplayNameSchema, EmailSchema, UsernameSchema } from './identity.js';
import { passwordProblems } from './password.js';

describe('UsernameSchema', () => {
  it.each(['abc', 'ali-veli', '007', 'a'.repeat(32)])('accepts %j', (name) => {
    expect(UsernameSchema.parse(name)).toBe(name);
  });

  it('normalises case and surrounding spaces', () => {
    expect(UsernameSchema.parse('  Ali-Veli ')).toBe('ali-veli');
  });

  it.each(['ab', 'a'.repeat(33), '-ali', 'ali-', 'al--i', 'al_i', 'alı', 'ali veli', 'admin', 'api', '_next', 'settings'])(
    'rejects %j',
    (name) => {
      expect(UsernameSchema.safeParse(name).success).toBe(false);
    },
  );
});

describe('EmailSchema / DisplayNameSchema', () => {
  it('lower-cases e-mail addresses and rejects invalid ones', () => {
    expect(EmailSchema.parse(' Ali@Example.COM ')).toBe('ali@example.com');
    expect(EmailSchema.safeParse('not-an-email').success).toBe(false);
  });

  it('requires a 1-100 character display name', () => {
    expect(DisplayNameSchema.safeParse('  ').success).toBe(false);
    expect(DisplayNameSchema.safeParse('x'.repeat(101)).success).toBe(false);
    expect(DisplayNameSchema.parse(' Ali Veli ')).toBe('Ali Veli');
  });
});

describe('passwordProblems', () => {
  const user = { username: 'aliveli', email: 'ali.veli@example.com' };

  it('accepts a long, unrelated passphrase', () => {
    expect(passwordProblems('mavi bisiklet sabah yedide', user)).toEqual([]);
  });

  it('enforces 6-128 characters, counting code points (ADR-078)', () => {
    expect(passwordProblems('kısa1', user)).toEqual(['too_short']);
    expect(passwordProblems('deniz9', user)).toEqual([]);
    expect(passwordProblems('x'.repeat(129) + 'y', user)).toEqual(['too_long']);
    // 6 emoji = 6 characters (12 UTF-16 units)
    expect(passwordProblems('🔒'.repeat(5) + '🔑', user)).toEqual([]);
  });

  it('rejects passwords containing the username (case-insensitive) but not the e-mail local part (ADR-078 §4)', () => {
    expect(passwordProblems('my-AliVeli-password', user)).toContain('contains_username');
    expect(passwordProblems('xx-ali.veli-2026-xx', user)).toEqual([]);
  });

  it('rejects common passwords and single repeated characters', () => {
    expect(passwordProblems('Password1234', user)).toEqual(['common']);
    expect(passwordProblems('Galatasaray1905', user)).toEqual(['common']);
    expect(passwordProblems('zzzzzzzzzzzzzz', user)).toEqual(['common']);
    expect(passwordProblems('123456', user)).toEqual(['common']);
    expect(passwordProblems('Qwerty123', user)).toEqual(['common']);
  });
});
