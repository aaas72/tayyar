import { z } from 'zod';

/**
 * Mentions (ADR-070 §2): `@username` in issue and pull request texts. One
 * reading for the API (who is notified) and the web (what becomes a link).
 */

/** At most this many different people in one text: more is 422 too_many_mentions (ADR-070 §5). */
export const MENTION_LIMIT = 50;
/** Suggestions returned for one query (ADR-070 §9). */
export const MENTIONABLE_LIMIT = 8;

/**
 * `@name` where name follows USERNAME_PATTERN. Not after a letter, digit,
 * `_`, `.`, `@`, `/` or backtick (e-mail addresses, paths, URLs), not
 * followed by a letter, digit or `-`. Case-insensitive; callers lowercase.
 * Global: use with matchAll, or reset lastIndex.
 */
export const MENTION_PATTERN = /(?<![\p{L}\p{N}_.@/`])@([a-z0-9][a-z0-9-]{1,30}[a-z0-9])(?![\p{L}\p{N}-])/giu;

const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/**
 * The parts of a Markdown text that are prose: fenced and indented code
 * blocks, inline code spans and links (text and address) are blanked out
 * with spaces, so positions and line breaks stay where they were.
 */
export function proseOf(markdown: string): string {
  const lines = markdown.split('\n');
  const out: string[] = [];
  let fence: string | null = null;
  let previousBlank = true;
  let inIndented = false;
  for (const line of lines) {
    if (fence) {
      const close = FENCE.exec(line);
      if (close && close[1]![0] === fence[0] && close[1]!.length >= fence.length && line.trim() === close[1]) fence = null;
      out.push('');
      continue;
    }
    const open = FENCE.exec(line);
    if (open) {
      fence = open[1]!;
      out.push('');
      previousBlank = false;
      inIndented = false;
      continue;
    }
    const blank = line.trim() === '';
    // an indented code block starts after a blank line and goes on while lines stay indented (or blank)
    if (!blank && /^( {4}|\t)/.test(line) && (previousBlank || inIndented)) {
      inIndented = true;
      out.push('');
      previousBlank = false;
      continue;
    }
    if (!blank) inIndented = false;
    previousBlank = blank;
    out.push(blankInline(line));
  }
  return out.join('\n');
}

/** Inline code spans and links on one line, replaced by spaces. */
function blankInline(line: string): string {
  let s = line;
  // code spans: a run of backticks up to the next run of the same length
  s = s.replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (m) => ' '.repeat(m.length));
  // links and images: [text](address) and autolinks <scheme:...>
  s = s.replace(/!?\[[^\]]*\]\([^)]*\)/g, (m) => ' '.repeat(m.length));
  s = s.replace(/<[a-z][a-z0-9+.-]*:[^>\s]*>/gi, (m) => ' '.repeat(m.length));
  return s;
}

/** Different usernames mentioned in prose, lowercase, in order of first appearance. */
export function extractMentions(markdown: string): string[] {
  const seen = new Set<string>();
  for (const m of proseOf(markdown).matchAll(MENTION_PATTERN)) seen.add(m[1]!.toLowerCase());
  return [...seen];
}

export const MentionableQuerySchema = z.strictObject({ q: z.string().trim().max(64).default('') });
export const MentionableSchema = z.object({ username: z.string(), displayName: z.string() });
export type Mentionable = z.infer<typeof MentionableSchema>;
export const MentionableListSchema = z.array(MentionableSchema);
