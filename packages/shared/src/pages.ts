import { z } from 'zod';
import { BranchNameSchema } from './git.js';

/**
 * Pages (Phase 15, ADR-066): a repository's static site on its own host
 * name under PAGES_DOMAIN, built from a branch folder or the CI output,
 * with pull request previews.
 */

/** Site size limits (§6); the API reads overrides from the environment. */
export const PAGES_MAX_SITE_BYTES_DEFAULT = 200 * 1024 * 1024;
export const PAGES_MAX_FILES_DEFAULT = 20_000;
export const PAGES_MAX_FILE_BYTES = 50 * 1024 * 1024;
/** Successful production builds kept for rolling back (§6). */
export const PAGES_KEEP_BUILDS = 5;
/** Open previews per repository; the oldest goes first (§6). */
export const PAGES_MAX_PREVIEWS = 20;
/** Site login code lifetime and site session cap (§4). */
export const PAGES_AUTH_CODE_SECONDS = 60;
export const PAGES_SESSION_MAX_HOURS = 12;
export const PAGES_COOKIE = '__Host-tayyar_pages';
/** Reserved path prefix on a site for the login callback (§4). */
export const PAGES_CALLBACK_PATH = '/__tayyar/callback';

export const PAGES_LABEL_MAX = 40;
/** Lowercase letters and digits, single hyphens between them (`--` separates previews). */
export const PAGES_LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,39}$/;
export const PAGES_RESERVED_LABELS: ReadonlySet<string> = new Set([
  'pages', 'www', 'api', 'admin', 'git', 'raw', 'static', 'assets', 'cdn', 'mail', 'smtp', 'auth', 'login', 'tayyar', 'internal',
]);

export function isValidPagesLabel(label: string): boolean {
  return PAGES_LABEL_PATTERN.test(label) && !PAGES_RESERVED_LABELS.has(label);
}

export const PagesLabelSchema = z
  .string()
  .trim()
  .toLowerCase()
  .refine(
    (v) => PAGES_LABEL_PATTERN.test(v),
    'pages_label_invalid',
  )
  .refine((v) => !PAGES_RESERVED_LABELS.has(v), 'pages_label_reserved');

/**
 * The label a new site gets (§7): `<namespace>-<repo>`, lowercased, every
 * run of other characters one hyphen, cut to the maximum length. Null when
 * nothing usable is left (the API then picks a random one).
 */
export function derivePagesLabel(namespace: string, repo: string): string | null {
  let label = `${namespace}-${repo}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  label = label.slice(0, PAGES_LABEL_MAX).replace(/-+$/, '');
  return isValidPagesLabel(label) ? label : null;
}

/** Host label of a site or of a pull request preview. */
export function pagesHostLabel(label: string, preview: number | null): string {
  return preview === null ? label : `${label}--pr-${preview}`;
}

export interface PagesHost {
  label: string;
  /** pull request number for a preview host */
  preview: number | null;
}

const HOST_LABEL = /^([a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,39})(?:--pr-([1-9][0-9]{0,8}))?$/;

/**
 * Parses `<label>[--pr-<n>].<domain>[:port]` (case-insensitive). Anything
 * else, including deeper names and the bare domain, is null.
 */
export function parsePagesHost(host: string, domain: string): PagesHost | null {
  if (!domain) return null;
  const name = host.toLowerCase().replace(/:\d{1,5}$/, '');
  const suffix = `.${domain.toLowerCase()}`;
  if (!name.endsWith(suffix)) return null;
  const m = HOST_LABEL.exec(name.slice(0, -suffix.length));
  if (!m?.[1]) return null;
  return { label: m[1], preview: m[2] ? Number(m[2]) : null };
}

export function pagesUrl(scheme: string, domain: string, label: string, preview: number | null = null, port = ''): string {
  return `${scheme}://${pagesHostLabel(label, preview)}.${domain}${port ? `:${port}` : ''}/`;
}

/**
 * The folder a site is published from, relative to the repository root
 * (or to the CI workspace): `''` is the root. `/`, `./dist/` and `dist`
 * all become `dist`; `..`, empty segments and backslashes are refused.
 */
export function normalizePagesFolder(input: string): string | null {
  let v = input.trim().replace(/^\.\/+/, '').replace(/^\/+/, '').replace(/\/+$/, '');
  if (v === '' || v === '.') return '';
  if (v.length > 200 || /[\\\0]/.test(v)) return null;
  const parts = v.split('/');
  if (parts.length > 10) return null;
  if (parts.some((p) => p === '' || p === '.' || p === '..' || !/^[A-Za-z0-9._@+-]+$/.test(p))) return null;
  v = parts.join('/');
  return v;
}

export const PagesFolderSchema = z
  .string()
  .max(256)
  .default('')
  .transform((v, ctx) => {
    const folder = normalizePagesFolder(v);
    if (folder === null) {
      ctx.addIssue({ code: 'custom', message: 'pages_folder_invalid' });
      return z.NEVER;
    }
    return folder;
  });

export const PagesSourceSchema = z.enum(['branch', 'ci']);
export type PagesSource = z.infer<typeof PagesSourceSchema>;
export const PagesVisibilitySchema = z.enum(['repository', 'internal']);
export type PagesVisibility = z.infer<typeof PagesVisibilitySchema>;
export const PagesBuildStateSchema = z.enum(['queued', 'running', 'ready', 'failed', 'expired']);
export type PagesBuildState = z.infer<typeof PagesBuildStateSchema>;

/** `PUT /repos/:ns/:repo/pages`: turn on or change the site (§3, §6, §7). */
export const PutPagesRequestSchema = z.strictObject({
  source: PagesSourceSchema,
  /** source branch (both sources: CI output of commits on this branch goes live) */
  branch: BranchNameSchema,
  /** branch source only; ignored for CI (the job names its folder) */
  folder: PagesFolderSchema,
  visibility: PagesVisibilitySchema.default('repository'),
  spa: z.boolean().default(false),
  previews: z.boolean().default(true),
  /** host label; omitted keeps the current one (or derives one) */
  label: PagesLabelSchema.optional(),
});
export type PutPagesRequest = z.input<typeof PutPagesRequestSchema>;

export const PagesBuildSchema = z.object({
  id: z.uuid(),
  sha: z.string(),
  source: PagesSourceSchema,
  folder: z.string(),
  state: PagesBuildStateSchema,
  /** Turkish reason when failed */
  error: z.string().nullable(),
  bytes: z.number().int().nullable(),
  files: z.number().int().nullable(),
  /** what is on the site now */
  live: z.boolean(),
  createdAt: z.string(),
  finishedAt: z.string().nullable(),
});
export type PagesBuild = z.infer<typeof PagesBuildSchema>;

export const PagesSiteSchema = z.object({
  label: z.string(),
  url: z.string(),
  source: PagesSourceSchema,
  branch: z.string(),
  folder: z.string(),
  visibility: PagesVisibilitySchema,
  spa: z.boolean(),
  previews: z.boolean(),
  /** stopped by a system ADMIN (§3) */
  suspended: z.object({ at: z.string(), reason: z.string() }).nullable(),
  /** nothing ready to restore after a backup restore of a CI site (§6) */
  live: PagesBuildSchema.nullable(),
});
export type PagesSite = z.infer<typeof PagesSiteSchema>;

export const PagesInfoSchema = z.object({
  /** PAGES_DOMAIN is set on this server */
  configured: z.boolean(),
  site: PagesSiteSchema.nullable(),
  /** latest builds, newest first */
  builds: z.array(PagesBuildSchema),
  canManage: z.boolean(),
});
export type PagesInfo = z.infer<typeof PagesInfoSchema>;

/** A pull request's preview (§1, §6), in the pull request response. */
export const PagesPreviewSchema = z.object({
  /** null: no build for the head commit yet (CI still running or not configured) */
  state: PagesBuildStateSchema.nullable(),
  url: z.string(),
  sha: z.string(),
  error: z.string().nullable(),
  /** where builds come from: a CI site without a build needs CI to run for this commit */
  source: PagesSourceSchema,
});
export type PagesPreview = z.infer<typeof PagesPreviewSchema>;

/** GET …/pulls/:number/pages-preview: null when the site has no preview for it. */
export const PagesPreviewResponseSchema = z.object({ preview: PagesPreviewSchema.nullable() });
export type PagesPreviewResponse = z.infer<typeof PagesPreviewResponseSchema>;

/** `PUT /admin/repos/:ns/:repo/pages`: a system ADMIN stops or restarts a site (§3). */
export const AdminPagesRequestSchema = z.strictObject({
  enabled: z.boolean(),
  reason: z.string().trim().min(5, 'reason_too_short').max(500),
});
export type AdminPagesRequest = z.infer<typeof AdminPagesRequestSchema>;

/** `GET /pages-auth`: the login hand-off from the app to a site (§4). */
export const PagesAuthQuerySchema = z.strictObject({
  site: PagesLabelSchema,
  preview: z.coerce.number().int().min(1).max(999_999_999).optional(),
  path: z.string().max(2048).default('/'),
});
export type PagesAuthQuery = z.infer<typeof PagesAuthQuerySchema>;

/** The site address with a one-time login code (§4); the browser goes there. */
export const PagesAuthResponseSchema = z.object({ url: z.string() });
export type PagesAuthResponse = z.infer<typeof PagesAuthResponseSchema>;

/**
 * A safe in-site path to return to (§4): starts with one `/`, no `//`, no
 * backslash, no scheme, no control characters. Anything else becomes `/`.
 */
export function safePagesReturnPath(path: string): string {
  if (!path.startsWith('/') || path.startsWith('//') || /[\\\0-\x1f\x7f]/.test(path)) return '/';
  if (path.length > 2048) return '/';
  return path;
}
