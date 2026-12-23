import type { Diff, DiffHunk, DiffSide } from '@tayyar/shared';

/** A -U0 hunk header: old and new line ranges (count 0 = nothing on that side). */
export interface ChangedRange {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
}

/**
 * Where `line` (a line of the "from" side of a diff) is on the "to" side,
 * given that diff's -U0 hunks in order; null when the line itself changed
 * (ADR-043 §11). Lines before a hunk keep their number, lines after it
 * shift by what the hunk added or removed.
 */
export function mapLine(line: number, ranges: readonly ChangedRange[]): number | null {
  let shift = 0;
  for (const r of ranges) {
    if (r.oldCount === 0) {
      // pure insertion after old line oldStart
      if (line > r.oldStart) shift += r.newCount;
      else break;
      continue;
    }
    const last = r.oldStart + r.oldCount - 1;
    if (line < r.oldStart) break;
    if (line <= last) return null;
    shift += r.newCount - r.oldCount;
  }
  return line + shift;
}

/**
 * Where the range `start`–`end` is now, or null when any of its lines changed
 * or a line was inserted inside it (ADR-072 §4): a suggestion may only
 * replace exactly the lines it was written for.
 */
export function mapRange(start: number, end: number, ranges: readonly ChangedRange[]): { start: number; end: number } | null {
  const first = mapLine(start, ranges);
  if (first === null) return null;
  for (let line = start + 1; line <= end; line++) {
    if (mapLine(line, ranges) !== first + (line - start)) return null;
  }
  return { start: first, end: first + (end - start) };
}

/** Parses `@@ -a[,b] +c[,d] @@` headers of a -U0 diff of one file. */
export function parseRanges(patch: string): ChangedRange[] {
  const ranges: ChangedRange[] = [];
  for (const m of patch.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
    ranges.push({ oldStart: Number(m[1]), oldCount: m[2] === undefined ? 1 : Number(m[2]), newStart: Number(m[3]), newCount: m[4] === undefined ? 1 : Number(m[4]) });
  }
  return ranges;
}

/**
 * The hunk line a new comment points at, or null when `line` is not shown
 * in the diff on that side (ADR-043 §10): new side = context or added
 * lines of the file's new path, old side = context or deleted lines of its
 * old path. Collapsed files have no hunks, so nothing can be commented.
 */
export function findDiffLine(diff: Diff, path: string, side: DiffSide, line: number): { hunk: DiffHunk; index: number } | null {
  for (const file of diff.files) {
    if ((side === 'new' ? file.newPath : file.oldPath) !== path) continue;
    for (const hunk of file.hunks) {
      const index = hunk.lines.findIndex((l) =>
        side === 'new' ? l.newLine === line && (l.kind === 'context' || l.kind === 'add') : l.oldLine === line && (l.kind === 'context' || l.kind === 'delete'),
      );
      if (index >= 0) return { hunk, index };
    }
  }
  return null;
}

const PREFIX = { context: ' ', add: '+', delete: '-' } as const;

/** diff_hunk length limit (CHECK), the same as a comment body (ADR-072 §1). */
export const DIFF_HUNK_MAX = 65_536;

/**
 * The diff lines stored in diff_hunk: the commented lines (`startIndex` to
 * `index` of one hunk; one line when equal) and up to 3 lines before them
 * (ADR-043 §10, ADR-072 §1). Context lines are dropped first when it is too
 * long; null when the commented lines alone are.
 */
export function hunkSnippet(hunk: DiffHunk, index: number, startIndex = index): string | null {
  const shown = (from: number, to: number) =>
    hunk.lines
      .slice(from, to + 1)
      .filter((l) => l.kind !== 'no-newline')
      .map((l) => `${PREFIX[l.kind as keyof typeof PREFIX]}${l.text}`);
  const before = shown(0, startIndex - 1).slice(-3);
  const range = shown(startIndex, index);
  for (let keep = before.length; keep >= 0; keep--) {
    const text = [...before.slice(before.length - keep), ...range].join('\n');
    if (text.length <= DIFF_HUNK_MAX) return text;
  }
  return null;
}
