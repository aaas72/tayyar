import { z } from 'zod';

/**
 * Git input rules (GIT_ENGINE_DESIGN §5). The API applies them before any
 * value reaches `git`; the web uses the same rules for form hints only.
 */

/** Full object id: SHA-1 (40) or SHA-256 (64), lower-case hex. */
export const OBJECT_ID_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
export const isObjectId = (v: string): boolean => OBJECT_ID_PATTERN.test(v);

const REF_MAX_LENGTH = 255;
/** Characters git-check-ref-format forbids anywhere, plus space and backslash (§5). */
const REF_FORBIDDEN = /[\x00-\x20\x7f~^:?*[\\]/;

/**
 * Branch or tag name, a strict subset of `git check-ref-format --branch`:
 * no leading "-", no control characters, space, `~^:?*[\`, "..", "@{",
 * "//", no component starting with "." or ending with ".lock", no trailing
 * "/" or ".", and not "@" or "HEAD". Property-tested against real git.
 */
export function isValidRefName(name: string): boolean {
  if (name.length === 0 || name.length > REF_MAX_LENGTH) return false;
  if (name.startsWith('-') || name === '@' || name === 'HEAD') return false;
  if (REF_FORBIDDEN.test(name) || name.includes('..') || name.includes('@{')) return false;
  if (name.endsWith('/') || name.endsWith('.')) return false;
  return name.split('/').every((part) => part.length > 0 && !part.startsWith('.') && !part.endsWith('.lock'));
}

export const BranchNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(REF_MAX_LENGTH)
  .refine(isValidRefName, 'branch_name_invalid');

const PATH_MAX_BYTES = 4096;

/**
 * Repository-relative path ("" = root). UTF-8, no NUL, no leading "/", no
 * empty, "." or ".." components, at most 4096 bytes. A trailing "/" is
 * dropped. Returns null when invalid.
 */
export function normalizeRepoPath(path: string): string | null {
  const trimmed = path.endsWith('/') ? path.slice(0, -1) : path;
  if (trimmed === '') return '';
  if (trimmed.includes('\0') || trimmed.startsWith('/')) return null;
  if (new TextEncoder().encode(trimmed).length > PATH_MAX_BYTES) return null;
  const parts = trimmed.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return null;
  return trimmed;
}

export const RepoPathSchema = z
  .string()
  .max(PATH_MAX_BYTES)
  .default('')
  .transform((v, ctx) => {
    const path = normalizeRepoPath(v);
    if (path === null) {
      ctx.addIssue({ code: 'custom', message: 'invalid_path' });
      return z.NEVER;
    }
    return path;
  });

/** Branch name, tag name or full object id (GIT_ENGINE §5: no `HEAD~3`, no `main^{tree}`). */
export const RefSchema = z
  .string()
  .min(1)
  .max(REF_MAX_LENGTH)
  .refine((v) => isObjectId(v) || isValidRefName(v), 'invalid_ref');

export interface RefNames {
  branches: ReadonlySet<string>;
  tags: ReadonlySet<string>;
}

/**
 * Splits URL segments like ["feature", "x", "src", "a.ts"] into a ref and a
 * path. Ref names may contain "/", so the longest matching branch wins,
 * then the longest tag; a full object id is taken as is. null = no match.
 */
export function splitRefPath(segments: readonly string[], refs: RefNames): { ref: string; path: string } | null {
  if (segments.length === 0) return null;
  const first = segments[0] as string;
  if (isObjectId(first)) return { ref: first, path: segments.slice(1).join('/') };
  for (const names of [refs.branches, refs.tags]) {
    for (let i = segments.length; i >= 1; i--) {
      const candidate = segments.slice(0, i).join('/');
      if (names.has(candidate)) return { ref: candidate, path: segments.slice(i).join('/') };
    }
  }
  return null;
}
