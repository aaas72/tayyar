import { z } from 'zod';

/**
 * Code search (ADR-068): the query language, what is never indexed and the
 * response shapes. The API applies these rules; the web uses them for hints.
 */

/** Defaults of CODE_SEARCH_* and the fixed limits of §3, §5 and §7. */
export const CODE_SEARCH_DEFAULTS = {
  maxFileBytes: 512 * 1024,
  maxRepoBytes: 256 * 1024 * 1024,
  maxRepoFiles: 100_000,
  /** a longer line marks a minified / generated file */
  maxLineChars: 4096,
  timeoutMs: 5000,
  queryChars: 256,
  terms: 8,
  /** trigram index: a global search needs terms of at least this many characters */
  minTermChars: 3,
  pageSize: 20,
  /** matches counted at most; the UI shows "1000+" */
  countCap: 1000,
  contextLines: 1,
  groups: 3,
  linesPerFile: 10,
  lineChars: 300,
  /** go to file (§8) */
  maxPaths: 100_000,
} as const;

export interface Language {
  id: string;
  name: string;
}

const LANGUAGE_TABLE: ReadonlyArray<[id: string, name: string, extensions: string[]]> = [
  ['typescript', 'TypeScript', ['ts', 'tsx', 'mts', 'cts']],
  ['javascript', 'JavaScript', ['js', 'jsx', 'mjs', 'cjs']],
  ['json', 'JSON', ['json', 'jsonc', 'json5']],
  ['markdown', 'Markdown', ['md', 'markdown', 'mdx']],
  ['html', 'HTML', ['html', 'htm']],
  ['css', 'CSS', ['css']],
  ['scss', 'SCSS', ['scss', 'sass']],
  ['less', 'Less', ['less']],
  ['vue', 'Vue', ['vue']],
  ['svelte', 'Svelte', ['svelte']],
  ['python', 'Python', ['py', 'pyi']],
  ['java', 'Java', ['java']],
  ['kotlin', 'Kotlin', ['kt', 'kts']],
  ['csharp', 'C#', ['cs', 'csx']],
  ['go', 'Go', ['go']],
  ['rust', 'Rust', ['rs']],
  ['php', 'PHP', ['php']],
  ['ruby', 'Ruby', ['rb']],
  ['swift', 'Swift', ['swift']],
  ['dart', 'Dart', ['dart']],
  ['c', 'C', ['c', 'h']],
  ['cpp', 'C++', ['cpp', 'cc', 'cxx', 'hpp', 'hh', 'hxx']],
  ['shell', 'Shell', ['sh', 'bash', 'zsh']],
  ['powershell', 'PowerShell', ['ps1', 'psm1']],
  ['sql', 'SQL', ['sql']],
  ['yaml', 'YAML', ['yml', 'yaml']],
  ['toml', 'TOML', ['toml']],
  ['xml', 'XML', ['xml', 'svg', 'xsd', 'xsl']],
  ['ini', 'INI', ['ini', 'cfg', 'conf', 'properties']],
  ['dockerfile', 'Dockerfile', []],
  ['makefile', 'Makefile', ['mk']],
  ['text', 'Metin', ['txt']],
];

export const LANGUAGES: readonly Language[] = LANGUAGE_TABLE.map(([id, name]) => ({ id, name }));
const BY_EXTENSION = new Map(LANGUAGE_TABLE.flatMap(([id, , exts]) => exts.map((e) => [e, id] as const)));

/** The lower-case extension without the dot ('' when none; a leading dot alone is a name, not an extension). */
export function extensionOf(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** The language of a path, by name (Dockerfile, Makefile) or extension; null when unknown. */
export function languageOf(path: string): string | null {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
  if (name === 'dockerfile' || name.startsWith('dockerfile.') || name.endsWith('.dockerfile')) return 'dockerfile';
  if (name === 'makefile' || name === 'gnumakefile') return 'makefile';
  return BY_EXTENSION.get(extensionOf(path)) ?? null;
}

export function languageName(id: string): string {
  return LANGUAGES.find((l) => l.id === id)?.name ?? id;
}

/** Never text: skipped by name, without reading the blob. */
const BINARY_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'ico', 'bmp', 'tif', 'tiff', 'psd', 'woff', 'woff2', 'ttf', 'otf', 'eot', 'pdf', 'zip', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar', 'jar', 'war', 'exe', 'dll', 'so', 'dylib', 'o', 'a', 'class', 'pyc', 'wasm', 'mp3', 'mp4', 'mov', 'avi', 'webm', 'wav', 'ogg', 'flac', 'bin', 'dat', 'db', 'sqlite', 'lockb', 'docx', 'xlsx', 'pptx']);
const LOCK_FILES = new Set(['package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lockb', 'composer.lock', 'gemfile.lock', 'cargo.lock', 'poetry.lock']);
const ENV_EXAMPLES = new Set(['example', 'sample', 'template', 'dist']);

/**
 * Why a path never enters the index by name alone (§3), or null. Content
 * rules (binary, UTF-8, size, long lines) are the indexer's.
 */
export function excludedByPath(path: string): 'vendored' | 'lock_file' | 'secret_file' | 'minified' | 'binary' | null {
  const parts = path.split('/');
  if (parts.some((p) => p === 'node_modules')) return 'vendored';
  const name = (parts.at(-1) ?? '').toLowerCase();
  if (LOCK_FILES.has(name)) return 'lock_file';
  if (name === '.env' || (name.startsWith('.env.') && !ENV_EXAMPLES.has(name.slice(5)))) return 'secret_file';
  if (name.endsWith('.pem') || name.endsWith('.key') || name.endsWith('.p12') || name.endsWith('.pfx') || /^id_(rsa|dsa|ecdsa|ed25519)/.test(name)) return 'secret_file';
  if (/\.min\.(js|css|mjs)$/.test(name)) return 'minified';
  if (BINARY_EXTENSIONS.has(extensionOf(name))) return 'binary';
  return null;
}

// ---------------------------------------------------------------- query

export interface CodeSearchQuery {
  /** each must occur in the file; plain text, no wildcard */
  terms: string[];
  repo: { namespace: string; slug: string } | null;
  /** path prefix or part (substring of the path) */
  path: string | null;
  ext: string | null;
  lang: string | null;
  caseSensitive: boolean;
}

export type QueryError = 'query_empty' | 'query_too_long' | 'too_many_terms' | 'qualifier_repeated' | 'qualifier_invalid' | 'language_unknown';

const QUALIFIERS = new Set(['repo', 'path', 'ext', 'lang', 'case']);
const CONTROL = /[\x00-\x08\x0b-\x1f\x7f]/;

interface Token {
  text: string;
  quoted: boolean;
}

/** Whitespace-separated words; "double quotes" keep spaces (\" and \\ escape inside). An unclosed quote runs to the end. */
function tokens(input: string): Array<Token & { key?: string }> {
  const out: Array<Token & { key?: string }> = [];
  let i = 0;
  const readQuoted = (): string => {
    let s = '';
    i++; // opening quote
    while (i < input.length && input[i] !== '"') {
      if (input[i] === '\\' && (input[i + 1] === '"' || input[i + 1] === '\\')) i++;
      s += input[i++];
    }
    i++; // closing quote (or end)
    return s;
  };
  while (i < input.length) {
    if (/\s/.test(input[i]!)) {
      i++;
      continue;
    }
    if (input[i] === '"') {
      out.push({ text: readQuoted(), quoted: true });
      continue;
    }
    let word = '';
    while (i < input.length && !/\s/.test(input[i]!)) {
      if (input[i] === '"' && word.endsWith(':') && QUALIFIERS.has(word.slice(0, -1).toLowerCase())) break;
      word += input[i++];
    }
    const colon = word.indexOf(':');
    const key = colon > 0 ? word.slice(0, colon).toLowerCase() : '';
    if (QUALIFIERS.has(key)) {
      const value = colon === word.length - 1 && input[i] === '"' ? readQuoted() : word.slice(colon + 1);
      out.push({ key, text: value, quoted: false });
    } else {
      out.push({ text: word, quoted: false });
    }
  }
  return out;
}

/** Parses a search box query (§5). Every character of a term is searched as text. */
export function parseCodeQuery(input: string): { ok: true; query: CodeSearchQuery } | { ok: false; error: QueryError } {
  if (input.length > CODE_SEARCH_DEFAULTS.queryChars) return { ok: false, error: 'query_too_long' };
  const query: CodeSearchQuery = { terms: [], repo: null, path: null, ext: null, lang: null, caseSensitive: false };
  const seen = new Set<string>();
  for (const t of tokens(input.replace(CONTROL, ' '))) {
    if (!t.key) {
      if (t.text.length > 0) query.terms.push(t.text);
      continue;
    }
    if (seen.has(t.key)) return { ok: false, error: 'qualifier_repeated' };
    seen.add(t.key);
    const v = t.text;
    switch (t.key) {
      case 'repo': {
        const m = /^([^/\s]+)\/([^/\s]+)$/.exec(v);
        if (!m) return { ok: false, error: 'qualifier_invalid' };
        query.repo = { namespace: m[1]!.toLowerCase(), slug: m[2]!.toLowerCase() };
        break;
      }
      case 'path': {
        const p = v.replace(/^\/+/, '');
        if (p.length === 0) return { ok: false, error: 'qualifier_invalid' };
        query.path = p;
        break;
      }
      case 'ext': {
        const e = v.replace(/^\./, '').toLowerCase();
        if (!/^[a-z0-9_+-]{1,20}$/.test(e)) return { ok: false, error: 'qualifier_invalid' };
        query.ext = e;
        break;
      }
      case 'lang': {
        const l = v.toLowerCase();
        const found = LANGUAGES.find((x) => x.id === l || x.name.toLowerCase() === l);
        if (!found) return { ok: false, error: 'language_unknown' };
        query.lang = found.id;
        break;
      }
      case 'case': {
        const c = v.toLowerCase();
        if (c !== 'yes' && c !== 'no') return { ok: false, error: 'qualifier_invalid' };
        query.caseSensitive = c === 'yes';
        break;
      }
    }
  }
  if (query.terms.length === 0) return { ok: false, error: 'query_empty' };
  if (query.terms.length > CODE_SEARCH_DEFAULTS.terms) return { ok: false, error: 'too_many_terms' };
  return { ok: true, query };
}

/** A term the global search cannot look up through the trigram index (§5). */
export function shortTerm(query: CodeSearchQuery): string | null {
  return query.terms.find((t) => [...t].length < CODE_SEARCH_DEFAULTS.minTermChars) ?? null;
}

// ---------------------------------------------------------------- responses

export const CodeSearchParamsSchema = z.strictObject({
  q: z.string().max(CODE_SEARCH_DEFAULTS.queryChars * 4),
  page: z.coerce.number().int().min(1).max(Math.ceil(CODE_SEARCH_DEFAULTS.countCap / CODE_SEARCH_DEFAULTS.pageSize)).default(1),
});
export type CodeSearchParams = z.infer<typeof CodeSearchParamsSchema>;

const RepoRefSchema = z.object({ namespace: z.string(), slug: z.string(), defaultBranch: z.string() });

export const MatchLineSchema = z.object({
  number: z.number().int().min(1),
  text: z.string(),
  /** [start, end) in UTF-16 units of `text` */
  ranges: z.array(z.tuple([z.number().int().min(0), z.number().int().min(0)])),
});
export type MatchLine = z.infer<typeof MatchLineSchema>;

export const CodeSearchFileSchema = z.object({
  repository: RepoRefSchema,
  path: z.string(),
  language: z.string().nullable(),
  groups: z.array(z.object({ lines: z.array(MatchLineSchema) })),
  /** the file matched (all terms occur) but no line holds a term (terms on different lines) or more lines matched than shown */
  more: z.boolean(),
});
export type CodeSearchFile = z.infer<typeof CodeSearchFileSchema>;

export const CodeSearchResponseSchema = z.object({
  total: z.number().int().min(0),
  /** total stopped at countCap */
  capped: z.boolean(),
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1),
  files: z.array(CodeSearchFileSchema),
  facets: z.object({
    repositories: z.array(z.object({ namespace: z.string(), slug: z.string(), count: z.number().int() })),
    languages: z.array(z.object({ id: z.string(), name: z.string(), count: z.number().int() })),
  }),
  /** repositories whose index is behind their default branch or never built */
  indexing: z.array(z.string()),
  /** repositories over the index limits: some files are not searched */
  partial: z.array(z.string()),
});
export type CodeSearchResponse = z.infer<typeof CodeSearchResponseSchema>;

export const RepoPathsQuerySchema = z.strictObject({ ref: z.string().min(1).max(1024) });
export const RepoPathsResponseSchema = z.object({
  ref: z.string(),
  commit: z.string(),
  paths: z.array(z.string()),
  truncated: z.boolean(),
});
export type RepoPathsResponse = z.infer<typeof RepoPathsResponseSchema>;

export const CodeSearchStatusSchema = z.object({
  enabled: z.boolean(),
  repositories: z.object({ total: z.number().int(), ready: z.number().int(), queued: z.number().int(), running: z.number().int(), failed: z.number().int(), partial: z.number().int() }),
  files: z.number().int(),
  /** indexed text */
  bytes: z.number().int(),
  /** both tables with their indexes, on disk */
  diskBytes: z.number().int(),
  failures: z.array(z.object({ namespace: z.string(), slug: z.string(), error: z.string() })),
});
export type CodeSearchStatus = z.infer<typeof CodeSearchStatusSchema>;

export const CodeSearchRebuildSchema = z.strictObject({
  /** "namespace/slug"; omitted: every repository */
  repository: z
    .string()
    .regex(/^[^/\s]+\/[^/\s]+$/)
    .optional(),
});
export type CodeSearchRebuild = z.infer<typeof CodeSearchRebuildSchema>;
