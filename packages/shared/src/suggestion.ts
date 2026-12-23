/**
 * Code suggestions in line comments (ADR-072 §2): a fenced code block whose
 * info string is exactly `suggestion` holds the lines that replace the
 * commented line or range. One parser for the API (apply) and the web (show).
 */

/** Lines a comment may span (ADR-072 §1). */
export const SUGGESTION_RANGE_MAX = 50;
/** Suggestions applied in one commit at most (ADR-072 §10). */
export const SUGGESTION_BATCH_MAX = 20;
export const SUGGESTION_MESSAGE_MAX = 500;

export type ExtractedSuggestion =
  /** no suggestion block */
  | { kind: 'none' }
  /** exactly one block: its lines, without line ends (empty = delete the lines) */
  | { kind: 'one'; lines: string[] }
  /** more than one block: none can be applied */
  | { kind: 'many' };

/** An opening fence: up to 3 spaces, 3+ backticks or tildes, an info string (no backtick after backticks). */
const OPEN = /^( {0,3})(`{3,}|~{3,})(.*)$/;

/**
 * The suggestion in a Markdown text, following CommonMark fences at the top
 * level: a closing fence uses the same character, at least as long, with
 * nothing but spaces after it; an unclosed fence runs to the end. Content
 * lines lose up to the opening fence's indentation. Fences of other info
 * strings are skipped whole, so a ```suggestion inside them does not count.
 */
export function extractSuggestion(markdown: string): ExtractedSuggestion {
  const found = scan(markdown).blocks;
  if (found.length === 0) return { kind: 'none' };
  if (found.length > 1) return { kind: 'many' };
  return { kind: 'one', lines: found[0]!.body };
}

/**
 * A comment with exactly one suggestion, cut around it for display: the
 * Markdown before and after the block (line ends as LF) and its lines.
 * Null when there is none or more than one, as for extractSuggestion.
 */
export function splitSuggestion(markdown: string): { before: string; lines: string[]; after: string } | null {
  const { lines, blocks } = scan(markdown);
  if (blocks.length !== 1) return null;
  const { open, close, body } = blocks[0]!;
  return { before: lines.slice(0, open).join('\n'), lines: body, after: lines.slice(close + 1).join('\n') };
}

/** Suggestion blocks: the opening and closing fence lines (close = lines.length when unclosed) and the content. */
function scan(markdown: string): { lines: string[]; blocks: Array<{ open: number; close: number; body: string[] }> } {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Array<{ open: number; close: number; body: string[] }> = [];
  for (let i = 0; i < lines.length; i++) {
    const open = OPEN.exec(lines[i]!);
    if (!open) continue;
    const [, indent, fence, rest] = open as unknown as [string, string, string, string];
    if (fence[0] === '`' && rest.includes('`')) continue; // inline code, not a fence
    const info = rest.trim();
    const body: string[] = [];
    const close = new RegExp(`^ {0,3}${fence[0] === '`' ? '`' : '~'}{${fence.length},}[ \\t]*$`);
    let j = i + 1;
    for (; j < lines.length && !close.test(lines[j]!); j++) {
      const line = lines[j]!;
      let strip = 0;
      while (strip < indent.length && line[strip] === ' ') strip++;
      body.push(line.slice(strip));
    }
    if (info === 'suggestion') blocks.push({ open: i, close: j, body });
    i = j;
  }
  return { lines, blocks };
}
