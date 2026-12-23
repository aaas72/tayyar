import { describe, expect, it } from 'vitest';
import { BranchNameSchema, isValidRefName, normalizeRepoPath, RefSchema, RepoPathSchema, splitRefPath } from './git.js';

describe('isValidRefName', () => {
  it.each(['main', 'feature/x', 'release/1.2.3', 'a_b-c', 'ünicode', 'x@y', 'v1.0'])('accepts %j', (name) => {
    expect(isValidRefName(name)).toBe(true);
  });

  it.each([
    '', '-x', '--output=/tmp/x', 'HEAD', '@', 'a..b', 'a@{1}', 'a b', 'a\tb', 'a\nb', 'a\0b', 'a~1', 'a^', 'a:b', 'a?', 'a*', 'a[', 'a\\b',
    'a/', 'a.', 'a//b', '.a', 'a/.b', 'a.lock', 'a/b.lock/c', '$(id)'.replace('$', '~'), 'x'.repeat(256), '\x7f',
  ])('rejects %j', (name) => {
    expect(isValidRefName(name)).toBe(false);
  });

  it('BranchNameSchema trims and validates', () => {
    expect(BranchNameSchema.parse(' main ')).toBe('main');
    expect(BranchNameSchema.safeParse('-main').success).toBe(false);
  });
});

describe('RefSchema', () => {
  it('accepts branch names and full object ids only', () => {
    expect(RefSchema.safeParse('a'.repeat(40)).success).toBe(true);
    expect(RefSchema.safeParse('b'.repeat(64)).success).toBe(true);
    expect(RefSchema.safeParse('main').success).toBe(true);
    for (const bad of ['main~3', 'main^{tree}', 'HEAD', '--all', '-n']) expect(RefSchema.safeParse(bad).success).toBe(false);
  });
});

describe('normalizeRepoPath / RepoPathSchema', () => {
  it.each([
    ['', ''], ['src', 'src'], ['src/', 'src'], ['a/b/c.ts', 'a/b/c.ts'], ['-rf', '-rf'], ['ü ş.txt', 'ü ş.txt'],
  ])('accepts %j', (input, expected) => {
    expect(normalizeRepoPath(input)).toBe(expected);
  });

  it.each(['/etc/passwd', '../x', 'a/../b', 'a/./b', '.', '..', 'a//b', 'a\0b', 'x'.repeat(4097)])('rejects %j', (input) => {
    expect(normalizeRepoPath(input)).toBeNull();
    expect(RepoPathSchema.safeParse(input).success).toBe(false);
  });

  it('defaults to the root', () => {
    expect(RepoPathSchema.parse(undefined)).toBe('');
  });
});

describe('splitRefPath', () => {
  const refs = { branches: new Set(['main', 'feature', 'feature/x']), tags: new Set(['v1', 'main']) };

  it('prefers the longest branch, then tags, and takes object ids as is', () => {
    expect(splitRefPath(['feature', 'x', 'src', 'a.ts'], refs)).toEqual({ ref: 'feature/x', path: 'src/a.ts' });
    expect(splitRefPath(['feature', 'y'], refs)).toEqual({ ref: 'feature', path: 'y' });
    expect(splitRefPath(['main'], refs)).toEqual({ ref: 'main', path: '' });
    expect(splitRefPath(['v1', 'README.md'], refs)).toEqual({ ref: 'v1', path: 'README.md' });
    const oid = 'c'.repeat(40);
    expect(splitRefPath([oid, 'a'], refs)).toEqual({ ref: oid, path: 'a' });
  });

  it('returns null when nothing matches', () => {
    expect(splitRefPath(['nope', 'x'], refs)).toBeNull();
    expect(splitRefPath([], refs)).toBeNull();
  });
});
