import { describe, expect, it } from 'vitest';
import { cutUtf8, maskLog, maskTerms } from './ci-log.js';

describe('log masking', () => {
  it('masks every occurrence, longest secret first', () => {
    const terms = maskTerms(['s3cr3t-token', 's3cr3t']);
    expect(maskLog('a s3cr3t-token b s3cr3t c', terms)).toBe('a *** b *** c');
  });

  it('masks the lines of a multi-line secret one by one', () => {
    const key = '-----BEGIN KEY-----\nAAAABBBBCCCC\nDDDDEEEE\n-----END KEY-----';
    const terms = maskTerms([key]);
    expect(maskLog('line: DDDDEEEE\n', terms)).toBe('line: ***\n');
    expect(maskLog(key, terms)).toBe('***');
  });

  it('leaves values shorter than 4 characters alone', () => {
    expect(maskTerms(['abc', '', '  x  '])).toEqual([]);
    expect(maskLog('abc', maskTerms(['abc']))).toBe('abc');
  });

  it('treats secrets as text, not patterns', () => {
    expect(maskLog('price $1.00 (a+b)', maskTerms(['$1.00 (a+b)']))).toBe('price ***');
  });
});

describe('cutUtf8', () => {
  it('never splits a character', () => {
    expect(cutUtf8('şşş', 3)).toBe('ş');
    expect(cutUtf8('abc', 10)).toBe('abc');
    expect(Buffer.byteLength(cutUtf8('ğ'.repeat(100), 51))).toBe(50);
  });
});
