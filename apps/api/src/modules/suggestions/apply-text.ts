/** One suggestion on a file: lines `start`–`end` (1-based, inclusive) become `lines`. */
export interface LineEdit {
  start: number;
  end: number;
  lines: readonly string[];
}

export class LineEditOverlapError extends Error {}
export class LineEditRangeError extends Error {}

/**
 * Applies suggestions to a text (ADR-072 §4). Untouched lines keep their own
 * line ends; new lines get the file's usual one (CRLF when most lines end in
 * CRLF), and the last new line takes the end of the last replaced line, so a
 * file without a final newline stays without one. Edits must not overlap.
 */
export function applyLineEdits(text: string, edits: readonly LineEdit[]): string {
  const lines: Array<{ text: string; eol: string }> = [];
  for (const m of text.matchAll(/([^\r\n]*)(\r\n|\n|$)/g)) {
    if (m[0] === '' && m.index === text.length) break;
    lines.push({ text: m[1]!, eol: m[2]! });
  }
  const crlf = lines.filter((l) => l.eol === '\r\n').length;
  const lf = lines.filter((l) => l.eol === '\n').length;
  const usual = crlf > lf ? '\r\n' : '\n';

  const sorted = [...edits].sort((a, b) => a.start - b.start);
  for (let i = 0; i < sorted.length; i++) {
    const e = sorted[i]!;
    if (e.start < 1 || e.end < e.start || e.end > lines.length) throw new LineEditRangeError(`lines ${e.start}-${e.end} of ${lines.length}`);
    if (i > 0 && e.start <= sorted[i - 1]!.end) throw new LineEditOverlapError(`lines ${e.start}-${e.end}`);
  }
  // bottom up, so earlier line numbers stay valid
  for (const e of sorted.reverse()) {
    const lastEol = lines[e.end - 1]!.eol;
    const replacement = e.lines.map((t, i) => ({ text: t, eol: i === e.lines.length - 1 ? lastEol : usual }));
    lines.splice(e.start - 1, e.end - e.start + 1, ...replacement);
  }
  return lines.map((l) => l.text + l.eol).join('');
}
