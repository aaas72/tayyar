import type { Diff } from '@tayyar/shared';
import { DIFF_HUNK_MAX, findDiffLine, hunkSnippet, mapLine, mapRange, parseRanges } from './review-position.js';

describe('mapLine (ADR-043 §11)', () => {
  it('no changes: same line', () => {
    expect(mapLine(10, [])).toBe(10);
  });

  it('lines before a hunk stay, lines after it shift, lines inside it are outdated', () => {
    // old 5-6 replaced by new 5-8 (+2)
    const ranges = parseRanges('@@ -5,2 +5,4 @@ x\n');
    expect(mapLine(4, ranges)).toBe(4);
    expect(mapLine(5, ranges)).toBeNull();
    expect(mapLine(6, ranges)).toBeNull();
    expect(mapLine(7, ranges)).toBe(9);
  });

  it('pure insertions and deletions', () => {
    // 3 lines inserted after old line 2; old line 8 deleted
    const ranges = parseRanges('@@ -2,0 +3,3 @@\n@@ -8 +10,0 @@\n');
    expect(ranges).toEqual([
      { oldStart: 2, oldCount: 0, newStart: 3, newCount: 3 },
      { oldStart: 8, oldCount: 1, newStart: 10, newCount: 0 },
    ]);
    expect(mapLine(2, ranges)).toBe(2);
    expect(mapLine(3, ranges)).toBe(6);
    expect(mapLine(8, ranges)).toBeNull();
    expect(mapLine(9, ranges)).toBe(11);
  });

  it('insertion at the top of the file (after line 0)', () => {
    expect(mapLine(1, parseRanges('@@ -0,0 +1,2 @@\n'))).toBe(3);
  });
});

describe('findDiffLine and hunkSnippet (ADR-043 §10)', () => {
  const diff: Diff = {
    fileCount: 2,
    additions: 2,
    deletions: 1,
    truncated: false,
    files: [
      {
        status: 'modified',
        oldPath: 'a.txt',
        newPath: 'a.txt',
        oldMode: '100644',
        newMode: '100644',
        similarity: null,
        additions: 2,
        deletions: 1,
        binary: false,
        collapsed: null,
        hunks: [
          {
            header: '@@ -1,4 +1,5 @@',
            lines: [
              { kind: 'context', oldLine: 1, newLine: 1, text: 'one' },
              { kind: 'context', oldLine: 2, newLine: 2, text: 'two' },
              { kind: 'delete', oldLine: 3, newLine: null, text: 'three' },
              { kind: 'add', oldLine: null, newLine: 3, text: 'THREE' },
              { kind: 'add', oldLine: null, newLine: 4, text: 'three and a half' },
              { kind: 'context', oldLine: 4, newLine: 5, text: 'four' },
            ],
          },
        ],
      },
      { status: 'modified', oldPath: 'b.bin', newPath: 'b.bin', oldMode: '100644', newMode: '100644', similarity: null, additions: 0, deletions: 0, binary: true, collapsed: 'binary', hunks: [] },
    ],
  };

  it('finds context and added lines on the new side, context and deleted lines on the old side', () => {
    expect(findDiffLine(diff, 'a.txt', 'new', 4)?.index).toBe(4);
    expect(findDiffLine(diff, 'a.txt', 'new', 5)?.index).toBe(5);
    expect(findDiffLine(diff, 'a.txt', 'old', 3)?.index).toBe(2);
    expect(findDiffLine(diff, 'a.txt', 'old', 4)?.index).toBe(5);
  });

  it('nothing outside the hunks, in other files or in collapsed files', () => {
    expect(findDiffLine(diff, 'a.txt', 'new', 6)).toBeNull();
    expect(findDiffLine(diff, 'a.txt', 'old', 5)).toBeNull();
    expect(findDiffLine(diff, 'missing.txt', 'new', 1)).toBeNull();
    expect(findDiffLine(diff, 'b.bin', 'new', 1)).toBeNull();
  });

  it('keeps the last 4 lines up to the commented one, with diff prefixes', () => {
    const found = findDiffLine(diff, 'a.txt', 'new', 4)!;
    expect(hunkSnippet(found.hunk, found.index)).toBe(' two\n-three\n+THREE\n+three and a half');
    const first = findDiffLine(diff, 'a.txt', 'new', 1)!;
    expect(hunkSnippet(first.hunk, first.index)).toBe(' one');
  });

  it('a range keeps all its lines and up to 3 before; context goes first when too long (ADR-072 §1)', () => {
    const start = findDiffLine(diff, 'a.txt', 'new', 3)!;
    const end = findDiffLine(diff, 'a.txt', 'new', 5)!;
    expect(hunkSnippet(end.hunk, end.index, start.index)).toBe(' one\n two\n-three\n+THREE\n+three and a half\n four');
    const long = 'x'.repeat(DIFF_HUNK_MAX - 3); // "+" + long fits, with " önce\n" it does not
    const big = { header: '', lines: [{ kind: 'context' as const, oldLine: 1, newLine: 1, text: 'önce' }, { kind: 'add' as const, oldLine: null, newLine: 2, text: long }] };
    expect(hunkSnippet(big, 1)).toBe(`+${long}`);
    expect(hunkSnippet({ header: '', lines: [{ kind: 'add', oldLine: null, newLine: 1, text: 'y'.repeat(DIFF_HUNK_MAX) }] }, 0)).toBeNull();
  });
});

describe('mapRange (ADR-072 §4)', () => {
  it('moves a range whose lines did not change; null when one changed or a line came inside it', () => {
    // one line added after line 2, line 20 changed
    const ranges = parseRanges('@@ -2,0 +3 @@\n+new\n@@ -20 +21 @@\n-a\n+b\n');
    expect(mapRange(5, 7, ranges)).toEqual({ start: 6, end: 8 });
    expect(mapRange(1, 2, ranges)).toEqual({ start: 1, end: 2 });
    expect(mapRange(19, 21, ranges)).toBeNull();
    expect(mapRange(2, 3, ranges)).toBeNull(); // the insertion lies between 2 and 3
    expect(mapRange(4, 4, [])).toEqual({ start: 4, end: 4 });
  });
});
