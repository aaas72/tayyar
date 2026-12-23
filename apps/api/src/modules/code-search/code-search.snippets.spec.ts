import { describe, expect, it } from 'vitest';
import { snippets, termPattern } from './code-search.snippets.js';

const file = ['import x', 'const a = 1;', 'export function useAuth() {', '  return useAuthState();', '}', '', 'line 7', 'line 8', 'useAuth again', 'end'].join('\n') + '\n';

describe('snippets (ADR-068 §7)', () => {
  it('groups matching lines with one line of context and highlights every match', () => {
    const r = snippets(file, ['useAuth'], false);
    expect(r.more).toBe(false);
    expect(r.groups).toHaveLength(2);
    expect(r.groups[0]!.lines.map((l) => l.number)).toEqual([2, 3, 4, 5]);
    expect(r.groups[0]!.lines[1]).toEqual({ number: 3, text: 'export function useAuth() {', ranges: [[16, 23]] });
    expect(r.groups[0]!.lines[2]!.ranges).toEqual([[9, 16]]);
    expect(r.groups[1]!.lines.map((l) => l.number)).toEqual([8, 9, 10]);
  });

  it('is case-insensitive unless asked, and treats terms as text', () => {
    expect(snippets(file, ['USEAUTH'], false).groups).toHaveLength(2);
    expect(snippets(file, ['USEAUTH'], true).groups).toHaveLength(0);
    expect(snippets('a.b\naxb\n', ['a.b'], false).groups[0]!.lines.filter((l) => l.ranges.length > 0).map((l) => l.number)).toEqual([1]);
    expect(termPattern(['(', '[x]', '$'], false).test('[x]')).toBe(true);
  });

  it('keeps to the group and line limits and says there is more', () => {
    const many = Array.from({ length: 50 }, (_, i) => (i % 5 === 0 ? `hit ${i}` : `x ${i}`)).join('\n');
    const r = snippets(many, ['hit'], false, { contextLines: 1, groups: 3, linesPerFile: 10, lineChars: 300 });
    expect(r.groups).toHaveLength(3);
    expect(r.groups.flatMap((g) => g.lines).length).toBeLessThanOrEqual(10);
    expect(r.more).toBe(true);
  });

  it('cuts a long line to a window around the match and keeps CR out', () => {
    const long = `${'a'.repeat(1000)}needle${'b'.repeat(1000)}`;
    const [l] = snippets(long, ['needle'], false, { contextLines: 0, groups: 3, linesPerFile: 10, lineChars: 300 }).groups[0]!.lines;
    expect(l!.text).toHaveLength(300);
    const [a, b] = l!.ranges[0]!;
    expect(l!.text.slice(a, b)).toBe('needle');
    expect(snippets('crlf here\r\n', ['here'], false).groups[0]!.lines[0]!.text).toBe('crlf here');
  });

  it('a file whose terms match only through database case folding still shows, marked as more', () => {
    expect(snippets('nothing\n', ['zzz'], false)).toEqual({ groups: [], more: true });
  });
});
