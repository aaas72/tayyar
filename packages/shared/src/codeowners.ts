/**
 * CODEOWNERS (ADR-073 §1–2): who owns which files of a repository. One
 * parser and matcher for the API (reviewers, merge rule) and the web.
 */
import { USERNAME_PATTERN } from './identity.js';

/** Where the file is looked for, first found wins (ADR-073 §1). */
export const CODEOWNERS_PATHS = ['.tayyar/CODEOWNERS', '.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS'] as const;
export const CODEOWNERS_MAX_BYTES = 64 * 1024;
export const CODEOWNERS_MAX_LINES = 2_000;

export type CodeOwnersProblemKind =
  /** the whole file is ignored: over CODEOWNERS_MAX_BYTES or CODEOWNERS_MAX_LINES */
  | 'too_large'
  /** the line is skipped: `!`, `[ ]` or an empty pattern */
  | 'invalid_pattern'
  /** `@org/team` or an e-mail address: not supported, the owner is left out */
  | 'unsupported_owner'
  /** not `@name` with a valid user name: left out */
  | 'invalid_owner'
  /** no such active user, or one who cannot review in this repository (set by the API) */
  | 'unknown_owner';

export interface CodeOwnersProblem {
  /** 1-based; null for the whole file */
  line: number | null;
  kind: CodeOwnersProblemKind;
  /** the pattern or owner in question, as written */
  value: string | null;
}

export interface CodeOwnersRule {
  line: number;
  pattern: string;
  /** user names, lower case, each once; empty = the files have no owner */
  owners: string[];
  matches: (path: string) => boolean;
}

export interface ParsedCodeOwners {
  rules: CodeOwnersRule[];
  problems: CodeOwnersProblem[];
}

/**
 * Lines `pattern @owner …`; `#` starts a comment (at the start of a line or
 * of a word), `\#` is a literal `#`. Lines with a bad pattern are skipped;
 * bad owners are left out of their line, which still applies.
 */
export function parseCodeOwners(text: string): ParsedCodeOwners {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  if (new TextEncoder().encode(text).length > CODEOWNERS_MAX_BYTES || lines.length > CODEOWNERS_MAX_LINES) {
    return { rules: [], problems: [{ line: null, kind: 'too_large', value: null }] };
  }
  const rules: CodeOwnersRule[] = [];
  const problems: CodeOwnersProblem[] = [];
  lines.forEach((raw, i) => {
    const line = i + 1;
    const words = splitWords(raw);
    if (words.length === 0) return;
    const [pattern, ...rest] = words as [string, ...string[]];
    const matches = compilePattern(pattern);
    if (!matches) {
      problems.push({ line, kind: 'invalid_pattern', value: pattern });
      return;
    }
    const owners: string[] = [];
    for (const word of rest) {
      if (!word.startsWith('@')) {
        problems.push({ line, kind: word.includes('@') ? 'unsupported_owner' : 'invalid_owner', value: word });
        continue;
      }
      const name = word.slice(1).toLowerCase();
      if (name.includes('/')) problems.push({ line, kind: 'unsupported_owner', value: word });
      else if (!USERNAME_PATTERN.test(name)) problems.push({ line, kind: 'invalid_owner', value: word });
      else if (!owners.includes(name)) owners.push(name);
    }
    rules.push({ line, pattern, owners, matches });
  });
  return { rules, problems };
}

/** The rule that decides a path's owners: the last one that matches (GitHub's rule); null = no owner. */
export function ruleFor(rules: readonly CodeOwnersRule[], path: string): CodeOwnersRule | null {
  for (let i = rules.length - 1; i >= 0; i--) if (rules[i]!.matches(path)) return rules[i]!;
  return null;
}

/** Words of a line up to a comment; `\` keeps the next character (`\#`, `\ `). */
function splitWords(line: string): string[] {
  const words: string[] = [];
  let word = '';
  let started = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (c === '\\' && i + 1 < line.length) {
      word += c + line[i + 1];
      started = true;
      i++;
    } else if (c === ' ' || c === '\t') {
      if (started) words.push(word);
      word = '';
      started = false;
    } else if (c === '#' && !started) {
      break;
    } else {
      word += c;
      started = true;
    }
  }
  if (started) words.push(word);
  return words;
}

/**
 * A gitignore-style pattern as GitHub reads it in CODEOWNERS:
 * - a `/` at the start or in the middle anchors it at the root; without one it matches at any depth;
 * - a trailing `/` matches a directory, so everything in it;
 * - a pattern naming a directory also owns what is in it, except one ending in `/*`
 *   (GitHub: `docs/*` owns `docs/a.md`, not `docs/b/c.md`);
 * - `*` and `?` stay within a path part, `**` crosses parts;
 * - `!` and `[ ]` are not supported (null).
 */
function compilePattern(pattern: string): ((path: string) => boolean) | null {
  if (pattern.startsWith('!') || /(?<!\\)[[\]]/.test(pattern)) return null;
  let p = pattern;
  const dirOnly = p.endsWith('/') && p.length > 1;
  if (dirOnly) p = p.slice(0, -1);
  const anchored = p.includes('/');
  if (p.startsWith('/')) p = p.slice(1);
  if (p === '') return null;
  const parts = p.split('/');
  if (parts.some((part) => part === '')) return null;

  let body = '';
  parts.forEach((part, i) => {
    const last = i === parts.length - 1;
    if (part === '**') {
      body += i === 0 ? (last ? '.*' : '(?:.*/)?') : last ? '/.*' : '/(?:.*/)?';
      return;
    }
    if (i > 0 && parts[i - 1] !== '**') body += '/';
    body += partRegex(part);
  });
  const regex = new RegExp(`^${anchored ? '' : '(?:.*/)?'}${body}$`, 'u');
  const childrenOnly = parts.at(-1) === '*' && parts.length > 1;

  return (path: string) => {
    const segments = path.split('/');
    // the file itself (a directory-only pattern never names a file)
    if (!dirOnly && regex.test(path)) return true;
    if (childrenOnly) return false;
    // a directory above it
    for (let n = segments.length - 1; n >= 1; n--) if (regex.test(segments.slice(0, n).join('/'))) return true;
    return false;
  };
}

function partRegex(part: string): string {
  let out = '';
  for (let i = 0; i < part.length; i++) {
    const c = part[i]!;
    if (c === '\\' && i + 1 < part.length) out += escape(part[++i]!);
    else if (c === '*') {
      while (part[i + 1] === '*') i++; // other runs of asterisks are one
      out += '[^/]*';
    } else if (c === '?') out += '[^/]';
    else out += escape(c);
  }
  return out;
}

const escape = (c: string) => c.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/** The CODEOWNERS of a ref and what is wrong in it (ADR-073 §7–8). */
export interface CodeOwnersFile {
  ref: string;
  /** the file read; null = none of CODEOWNERS_PATHS */
  path: string | null;
  problems: CodeOwnersProblem[];
}
