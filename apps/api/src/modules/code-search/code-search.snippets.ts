import { CODE_SEARCH_DEFAULTS, type MatchLine } from '@tayyar/shared';

export interface SnippetOptions {
  contextLines: number;
  groups: number;
  linesPerFile: number;
  lineChars: number;
}

export const SNIPPET_DEFAULTS: SnippetOptions = {
  contextLines: CODE_SEARCH_DEFAULTS.contextLines,
  groups: CODE_SEARCH_DEFAULTS.groups,
  linesPerFile: CODE_SEARCH_DEFAULTS.linesPerFile,
  lineChars: CODE_SEARCH_DEFAULTS.lineChars,
};

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A regular expression matching any term as plain text; longer terms first so they win at the same position. */
export function termPattern(terms: readonly string[], caseSensitive: boolean): RegExp {
  const alternatives = [...new Set(terms)].sort((a, b) => b.length - a.length).map(escapeRegExp);
  return new RegExp(alternatives.join('|'), caseSensitive ? 'gu' : 'giu');
}

/**
 * The lines of a matching file to show (ADR-068 §7): lines holding a term,
 * with `contextLines` around them, merged into at most `groups` groups and
 * `linesPerFile` lines; long lines are cut to a window around the first
 * match. Highlight ranges are [start, end) offsets into the shown text, so
 * the web draws them as text, never as markup.
 */
export function snippets(content: string, terms: readonly string[], caseSensitive: boolean, opts: SnippetOptions = SNIPPET_DEFAULTS): { groups: Array<{ lines: MatchLine[] }>; more: boolean } {
  const pattern = termPattern(terms, caseSensitive);
  const lines = content.split('\n');
  if (lines.length > 1 && lines.at(-1) === '') lines.pop();
  const hits: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    pattern.lastIndex = 0;
    if (pattern.test(lines[i]!)) hits.push(i);
  }
  const groups: Array<{ lines: MatchLine[] }> = [];
  let shown = 0;
  let used = 0;
  let lastEnd = -1;
  for (const hit of hits) {
    const from = Math.max(hit - opts.contextLines, lastEnd + 1);
    const to = Math.min(hit + opts.contextLines, lines.length - 1);
    // a hit inside or right after the current group extends it
    const extend = groups.length > 0 && from === lastEnd + 1 && hit - opts.contextLines <= lastEnd + 1;
    if ((!extend && groups.length >= opts.groups) || shown >= opts.linesPerFile) break;
    const target = extend ? groups.at(-1)! : { lines: [] as MatchLine[] };
    for (let n = from; n <= to && shown < opts.linesPerFile; n++) {
      target.lines.push(line(lines[n]!, n + 1, pattern, opts.lineChars));
      shown++;
      lastEnd = n;
    }
    if (!extend) groups.push(target);
    if (hit <= lastEnd) used++;
    else break;
  }
  return { groups, more: used < hits.length || hits.length === 0 };
}

function line(raw: string, number: number, pattern: RegExp, max: number): MatchLine {
  const text0 = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
  const ranges: Array<[number, number]> = [];
  pattern.lastIndex = 0;
  for (let m = pattern.exec(text0); m; m = pattern.exec(text0)) {
    if (m[0].length === 0) {
      pattern.lastIndex++;
      continue;
    }
    ranges.push([m.index, m.index + m[0].length]);
  }
  if (text0.length <= max) return { number, text: text0, ranges };
  // a window that starts a little before the first match
  const start = Math.max(0, Math.min((ranges[0]?.[0] ?? 0) - Math.floor(max / 3), text0.length - max));
  const end = start + max;
  return {
    number,
    text: text0.slice(start, end),
    ranges: ranges.filter(([a, b]) => b > start && a < end).map(([a, b]) => [Math.max(a, start) - start, Math.min(b, end) - start]),
  };
}
