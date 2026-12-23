import type { DiffFile } from '@tayyar/shared';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, symlinkSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildDiff, emptyTree, parseHunks, parseNumstat, parseRaw, splitPatch } from './git-diff.js';

const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@x', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@x' };
const git = (cwd: string, args: string[]) => {
  const r = spawnSync('git', args, { cwd, env, shell: false });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr.toString()}`);
  return r.stdout;
};
const outputs = (cwd: string, a: string, b: string) => ({
  raw: git(cwd, ['diff', '--raw', '-z', '--no-abbrev', '-M', a, b]),
  numstat: git(cwd, ['diff', '--numstat', '-z', '-M', a, b]),
  patch: git(cwd, ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '-M', a, b]).toString('utf8'),
});

describe('git diff parsing', () => {
  it('parses hunks with line numbers and the no-newline marker', () => {
    const hunks = parseHunks('diff --git a/x b/x\nindex 1..2\n--- a/x\n+++ b/x\n@@ -1,3 +1,3 @@ fn\n a\n-b\n+B\n c\n\\ No newline at end of file\n@@ -10 +10,2 @@\n x\n+y\n');
    expect(hunks).toHaveLength(2);
    expect(hunks[0]).toEqual({
      header: '@@ -1,3 +1,3 @@ fn',
      lines: [
        { kind: 'context', oldLine: 1, newLine: 1, text: 'a' },
        { kind: 'delete', oldLine: 2, newLine: null, text: 'b' },
        { kind: 'add', oldLine: null, newLine: 2, text: 'B' },
        { kind: 'context', oldLine: 3, newLine: 3, text: 'c' },
        { kind: 'no-newline', oldLine: null, newLine: null, text: 'No newline at end of file' },
      ],
    });
    expect(hunks[1]!.lines.map((l) => [l.oldLine, l.newLine])).toEqual([[10, 10], [null, 11]]);
  });

  it('a content line that looks like a header stays content', () => {
    expect(splitPatch('diff --git a/x b/x\n@@ -1 +1 @@\n-diff --git a/y b/y\n+x\n')).toHaveLength(1);
    expect(parseHunks('diff --git a/x b/x\n@@ -1 +1 @@\n+@@ -9 +9 @@\n')[0]!.lines).toEqual([{ kind: 'add', oldLine: null, newLine: 1, text: '@@ -9 +9 @@' }]);
  });

  it('parses raw and numstat records with renames', () => {
    expect(parseRaw(Buffer.from(':100644 100644 a b R086\0old name\0new\tname\0:000000 100755 0 c A\0x\0'))).toEqual([
      { status: 'renamed', oldMode: '100644', newMode: '100644', oldPath: 'old name', newPath: 'new\tname', similarity: 86 },
      { status: 'added', oldMode: '000000', newMode: '100755', oldPath: null, newPath: 'x', similarity: null },
    ]);
    expect(parseNumstat(Buffer.from('1\t2\t\0old\0new\0-\t-\tbin\0'))).toEqual([
      { additions: 1, deletions: 2, binary: false },
      { additions: 0, deletions: 0, binary: true },
    ]);
  });

  it('matches real git: renames, binaries, type and mode changes, odd names', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tayyar-diff-'));
    try {
      git(dir, ['init', '-q', '-b', 'main', '.']);
      writeFileSync(join(dir, 'a.txt'), 'one\ntwo\nthree\n');
      writeFileSync(join(dir, 'old.txt'), 'keep\nthis\nfile\nfor\nrename\n');
      writeFileSync(join(dir, 'link'), 'x');
      writeFileSync(join(dir, 'bin.dat'), Buffer.from([0, 1, 2]));
      writeFileSync(join(dir, 'script.sh'), 's\n');
      writeFileSync(join(dir, 'we ird\tname.txt'), 'tab\n');
      git(dir, ['add', '-A']);
      git(dir, ['commit', '-qm', 'one']);
      writeFileSync(join(dir, 'a.txt'), 'one\nTWO\nthree\nfour');
      git(dir, ['mv', 'old.txt', 'new.txt']);
      rmSync(join(dir, 'link'));
      symlinkSync('a.txt', join(dir, 'link'));
      writeFileSync(join(dir, 'bin.dat'), Buffer.from([0, 1, 3]));
      chmodSync(join(dir, 'script.sh'), 0o755);
      writeFileSync(join(dir, 'new\nline.txt'), 'n\n');
      rmSync(join(dir, 'we ird\tname.txt'));
      git(dir, ['add', '-A']);
      git(dir, ['commit', '-qm', 'two']);

      const o = outputs(dir, 'HEAD~1', 'HEAD');
      const diff = buildDiff(o.raw, o.numstat, o.patch);
      const byPath: Record<string, DiffFile> = Object.fromEntries(diff.files.map((f) => [f.newPath ?? f.oldPath ?? "", f]));
      expect(diff.fileCount).toBe(7);
      expect(byPath['a.txt']).toMatchObject({ status: 'modified', additions: 2, deletions: 1, collapsed: null });
      expect(byPath['a.txt']!.hunks[0]!.lines.at(-1)).toMatchObject({ kind: 'no-newline' });
      expect(byPath['bin.dat']).toMatchObject({ binary: true, collapsed: 'binary', hunks: [] });
      expect(byPath['link']).toMatchObject({ status: 'type_changed', oldMode: '100644', newMode: '120000' });
      expect(byPath['link']!.hunks.map((h) => h.lines[0]!.kind)).toEqual(['delete', 'add']);
      expect(byPath['new\nline.txt']).toMatchObject({ status: 'added', oldPath: null, additions: 1 });
      expect(byPath['new.txt']).toMatchObject({ status: 'renamed', oldPath: 'old.txt', similarity: 100, hunks: [] });
      expect(byPath['script.sh']).toMatchObject({ status: 'modified', oldMode: '100644', newMode: '100755', hunks: [] });
      expect(byPath['we ird\tname.txt']).toMatchObject({ status: 'deleted', newPath: null, deletions: 1 });
      expect([diff.additions, diff.deletions]).toEqual([4, 3]);

      // root commit against the empty tree
      const root = outputs(dir, emptyTree(40), 'HEAD~1');
      expect(buildDiff(root.raw, root.numstat, root.patch).files.every((f) => f.status === 'added')).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('applies the file and line limits and the too-large fallback', () => {
    const raw = Buffer.from(Array.from({ length: 5 }, (_, i) => `:100644 100644 a b M\0f${i}\0`).join(''));
    const numstat = Buffer.from(Array.from({ length: 5 }, (_, i) => `3\t0\tf${i}\0`).join(''));
    const patch = Array.from({ length: 5 }, (_, i) => `diff --git a/f${i} b/f${i}\n@@ -0,0 +1,3 @@\n+a\n+b\n+c\n`).join('');

    const limited = buildDiff(raw, numstat, patch, { files: 3, lines: 7 });
    expect(limited).toMatchObject({ fileCount: 5, truncated: true, additions: 15 });
    expect(limited.files.map((f) => f.collapsed)).toEqual([null, null, 'too_many_lines']);

    expect(buildDiff(raw, numstat, null).files.every((f) => f.collapsed === 'too_large' && f.hunks.length === 0)).toBe(true);
    // sections that do not line up are never attached to the wrong file
    expect(buildDiff(raw, numstat, patch.split('diff --git a/f4')[0]!).files.every((f) => f.collapsed === 'too_large')).toBe(true);
  });
});
