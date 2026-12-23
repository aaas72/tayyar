import { describe, expect, it } from 'vitest';
import { WebCommitRequestSchema, defaultCommitMessage, encodeEditedText, writablePath } from './edit.js';

const oid = 'a'.repeat(40);
const req = (over: object = {}) => ({
  branch: 'main',
  baseOid: oid,
  message: 'README.md güncellendi',
  changes: [{ op: 'put', path: 'README.md', encoding: 'utf8', content: '# Merhaba\n' }],
  target: { kind: 'direct' },
  ...over,
});

describe('writablePath (ADR-067 §7)', () => {
  it('keeps ordinary paths, including non-ASCII and dots inside names', () => {
    for (const p of ['README.md', 'docs/kurulum.md', 'src/a.b/c.test.ts', 'görseller/logo şirket.png', '.github/x.yml', '.env.example', 'a/.gitignore', 'a/.gitkeep', 'a/.git-blame-ignore-revs', 'git~notes.md', 'x/.gitattributes'])
      expect(writablePath(p)).toBe(p);
  });

  it('refuses escapes, git internals, control characters and oversized parts', () => {
    for (const p of [
      '',
      '/etc/passwd',
      '../x',
      'a/../b',
      'a/./b',
      'a//b',
      'a/',
      '.git/config',
      'a/.GIT/hooks/pre-receive',
      'sub/.Git',
      // what Windows and macOS check out as .git (git fsck refuses these on push)
      '.git./config',
      '.git . /hooks/x',
      'a/.git::$INDEX_ALLOCATION/x',
      'GIT~1/config',
      '.g\u200cit/config',
      '.\ufeffGit/hooks/x',
      // submodule definitions: git checks their content on push, a web commit does not
      '.gitmodules',
      'sub/.GitModules ',
      'GITMOD~1',
      'gi7eba~2',
      'a\0b',
      'a\nb',
      'a\tb',
      'a\x7fb',
      'a\\b',
      `${'x'.repeat(256)}.md`,
      `${'ş'.repeat(128)}`,
      'a/'.repeat(2100) + 'b',
    ])
      expect(writablePath(p), JSON.stringify(p.slice(0, 40))).toBeNull();
  });
});

describe('WebCommitRequestSchema', () => {
  it('accepts edits, uploads, renames, deletes and a new branch', () => {
    expect(WebCommitRequestSchema.parse(req()).description).toBe('');
    const r = WebCommitRequestSchema.parse(
      req({
        baseOid: null,
        changes: [
          { op: 'put', path: 'a/b.png', encoding: 'base64', content: 'iVBORw0K' },
          { op: 'put', path: 'docs/yeni.md', from: 'docs/eski.md', encoding: 'utf8', content: 'x' },
          { op: 'delete', path: 'old.txt' },
        ],
        target: { kind: 'branch', branch: 'ayse-patch-1' },
      }),
    );
    expect(r.changes).toHaveLength(3);
  });

  it('refuses a path touched twice, a target equal to the branch, bad paths and an empty message', () => {
    const dup = WebCommitRequestSchema.safeParse(req({ changes: [{ op: 'put', path: 'a', encoding: 'utf8', content: '' }, { op: 'delete', path: 'a' }] }));
    expect(dup.success).toBe(false);
    const moved = WebCommitRequestSchema.safeParse(req({ changes: [{ op: 'put', path: 'b', from: 'a', encoding: 'utf8', content: '' }, { op: 'delete', path: 'a' }] }));
    expect(moved.success).toBe(false);
    expect(WebCommitRequestSchema.safeParse(req({ target: { kind: 'branch', branch: 'main' } })).success).toBe(false);
    expect(WebCommitRequestSchema.safeParse(req({ changes: [{ op: 'delete', path: '.git/HEAD' }] })).success).toBe(false);
    expect(WebCommitRequestSchema.safeParse(req({ message: '   ' })).success).toBe(false);
    expect(WebCommitRequestSchema.safeParse(req({ changes: [] })).success).toBe(false);
    expect(WebCommitRequestSchema.safeParse(req({ baseOid: 'HEAD' })).success).toBe(false);
    expect(WebCommitRequestSchema.safeParse(req({ target: { kind: 'branch', branch: '-x' } })).success).toBe(false);
    expect(WebCommitRequestSchema.safeParse({ ...req(), extra: 1 }).success).toBe(false);
  });
});

describe('text round trip (§9)', () => {
  it('restores CRLF line ends and the BOM; LF files stay LF', () => {
    expect(encodeEditedText('a\nb\n', { eol: 'crlf', bom: false })).toBe('a\r\nb\r\n');
    expect(encodeEditedText('a\r\nb', { eol: 'lf', bom: true })).toBe('﻿a\nb');
    expect(encodeEditedText('a\nb', null)).toBe('a\nb');
  });

  it('suggests messages in Turkish', () => {
    expect(defaultCommitMessage('update', 'README.md')).toBe('README.md güncellendi');
    expect(defaultCommitMessage('upload', 'logo.png', 3)).toBe('3 dosya yüklendi');
    expect(defaultCommitMessage('upload', 'logo.png')).toBe('logo.png yüklendi');
  });
});
