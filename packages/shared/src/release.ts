import { z } from 'zod';
import { isValidRefName, OBJECT_ID_PATTERN, RefSchema } from './git.js';
import { UserRefSchema } from './pull.js';
import { CommitSummarySchema } from './repo.js';

/**
 * Tags, releases and archives (Phase 8, ADR-044). The API decides; the web
 * uses the same SemVer rules for form hints and ordering.
 */

export const RELEASE_TITLE_MAX = 256;
export const RELEASE_NOTES_MAX = 65_536;
export const TAG_MESSAGE_MAX = 65_536;
export const RELEASE_PAGE_SIZE = 20;
/** Tags returned at most (ADR-044 §10); larger repositories are cut (truncated: true). */
export const TAG_LIST_LIMIT = 1_000;
/** Generated release notes (ADR-044 §7). */
export const RELEASE_NOTES_RANGE_LIMIT = 1_000;
export const RELEASE_NOTES_LIST_LIMIT = 250;

// ---------------------------------------------------------------- SemVer

const NUM = '(?:0|[1-9][0-9]*)';
const PRE_ID = '(?:0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*)';
const BUILD_ID = '[0-9a-zA-Z-]+';

/**
 * `v` + SemVer 2.0.0 (ADR-044 §4). The migration's CHECK uses the same
 * expression (PostgreSQL ARE accepts it as written).
 */
export const SEMVER_TAG_SOURCE = `^v(${NUM})\\.(${NUM})\\.(${NUM})(?:-(${PRE_ID}(?:\\.${PRE_ID})*))?(?:\\+(${BUILD_ID}(?:\\.${BUILD_ID})*))?$`;
const SEMVER_TAG = new RegExp(SEMVER_TAG_SOURCE);
const RELEASE_TAG_MAX = 255;

export interface SemVer {
  major: string;
  minor: string;
  patch: string;
  /** pre-release identifiers; empty = a stable version */
  prerelease: string[];
  build: string[];
}

/** Numbers stay strings, so 18-digit versions compare correctly. */
export function parseSemverTag(tag: string): SemVer | null {
  if (tag.length > RELEASE_TAG_MAX) return null;
  const m = SEMVER_TAG.exec(tag);
  if (!m) return null;
  return {
    major: m[1]!,
    minor: m[2]!,
    patch: m[3]!,
    prerelease: m[4] ? m[4].split('.') : [],
    build: m[5] ? m[5].split('.') : [],
  };
}

export const isSemverTag = (tag: string): boolean => parseSemverTag(tag) !== null;

/** Numeric strings without leading zeros: longer is larger. */
function compareNumeric(a: string, b: string): number {
  if (a.length !== b.length) return a.length < b.length ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

const isNumeric = (id: string) => /^[0-9]+$/.test(id);

/** SemVer 2.0.0 §11 precedence; build metadata is ignored. */
export function compareSemver(a: SemVer, b: SemVer): number {
  for (const key of ['major', 'minor', 'patch'] as const) {
    const c = compareNumeric(a[key], b[key]);
    if (c !== 0) return c;
  }
  if (a.prerelease.length === 0 || b.prerelease.length === 0) {
    // a version without pre-release is higher than one with it
    return a.prerelease.length === b.prerelease.length ? 0 : a.prerelease.length === 0 ? 1 : -1;
  }
  const n = Math.min(a.prerelease.length, b.prerelease.length);
  for (let i = 0; i < n; i++) {
    const x = a.prerelease[i]!;
    const y = b.prerelease[i]!;
    const xn = isNumeric(x);
    const yn = isNumeric(y);
    let c: number;
    if (xn && yn) c = compareNumeric(x, y);
    else if (xn !== yn) c = xn ? -1 : 1;
    else c = x < y ? -1 : x > y ? 1 : 0;
    if (c !== 0) return c;
  }
  return a.prerelease.length === b.prerelease.length ? 0 : a.prerelease.length < b.prerelease.length ? -1 : 1;
}

/** Highest-precedence tag first; ties (build metadata only) by name. */
export function sortSemverTagsDesc(tags: readonly string[]): string[] {
  return tags
    .map((name) => ({ name, v: parseSemverTag(name) }))
    .filter((t): t is { name: string; v: SemVer } => t.v !== null)
    .sort((x, y) => compareSemver(y.v, x.v) || (x.name < y.name ? -1 : x.name > y.name ? 1 : 0))
    .map((t) => t.name);
}

/**
 * Tag the generated notes start from (ADR-044 §7): the highest SemVer tag
 * below `tag`; for a stable `tag`, pre-releases are skipped. null = none.
 */
export function previousSemverTag(tag: string, candidates: readonly string[]): string | null {
  const current = parseSemverTag(tag);
  if (!current) return null;
  const stable = current.prerelease.length === 0;
  for (const name of sortSemverTagsDesc(candidates)) {
    const v = parseSemverTag(name)!;
    if (compareSemver(v, current) >= 0) continue;
    if (stable && v.prerelease.length > 0) continue;
    return name;
  }
  return null;
}

// ---------------------------------------------------------------- tags

export const TagNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine(isValidRefName, 'tag_name_invalid');

export const ReleaseTagSchema = z
  .string()
  .trim()
  .min(1)
  .max(RELEASE_TAG_MAX)
  .refine(isSemverTag, 'release_tag_invalid');

export const TagSchema = z.object({
  name: z.string(),
  /** the commit the tag points to (annotated tags peeled) */
  commit: CommitSummarySchema,
  annotated: z.boolean(),
  /** annotated tags only */
  tagger: z.object({ name: z.string(), email: z.string(), date: z.string() }).nullable(),
  /** first line of an annotated tag's message; "" for lightweight tags */
  subject: z.string(),
  /** the release that uses this tag, if any (drafts only for release.manage) */
  release: z.object({ title: z.string(), draft: z.boolean() }).nullable(),
});
export type Tag = z.infer<typeof TagSchema>;

export const TagListSchema = z.object({
  /** newest first */
  tags: z.array(TagSchema),
  truncated: z.boolean(),
  canManage: z.boolean(),
});
export type TagList = z.infer<typeof TagListSchema>;

export const CreateTagRequestSchema = z.strictObject({
  name: TagNameSchema,
  /** branch, tag or full commit id */
  target: RefSchema,
  /** "" = the tag name */
  message: z.string().max(TAG_MESSAGE_MAX).default(''),
});
export type CreateTagRequest = z.input<typeof CreateTagRequestSchema>;

// ---------------------------------------------------------------- releases

export const ReleaseTitleSchema = z.string().trim().min(1, 'title_required').max(RELEASE_TITLE_MAX);
export const ReleaseNotesSchema = z.string().max(RELEASE_NOTES_MAX);

export const ReleaseSchema = z.object({
  tagName: z.string(),
  /** commit the release points to: the tag's, or the stored target while the tag does not exist */
  targetOid: z.string().regex(OBJECT_ID_PATTERN),
  title: z.string(),
  notes: z.string(),
  prerelease: z.boolean(),
  draft: z.boolean(),
  /** the highest published stable release (ADR-044 §6) */
  latest: z.boolean(),
  /** false for a draft whose tag is created on publishing, or a tag lost outside the platform */
  tagExists: z.boolean(),
  author: UserRefSchema,
  createdAt: z.string(),
  publishedAt: z.string().nullable(),
});
export type Release = z.infer<typeof ReleaseSchema>;

export const ReleaseListQuerySchema = z.strictObject({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});

export const ReleaseListSchema = z.object({
  /** drafts first, then newest published */
  items: z.array(ReleaseSchema),
  page: z.number().int(),
  pageSize: z.number().int(),
  total: z.number().int(),
  canManage: z.boolean(),
  /** the latest stable release (ADR-044 §6), whichever page it is on */
  latest: ReleaseSchema.nullable(),
});
export type ReleaseList = z.infer<typeof ReleaseListSchema>;

export const CreateReleaseRequestSchema = z.strictObject({
  tagName: ReleaseTagSchema,
  /** needed when the tag does not exist yet; must match it when it does */
  target: RefSchema.optional(),
  title: ReleaseTitleSchema,
  notes: ReleaseNotesSchema.default(''),
  prerelease: z.boolean().default(false),
  draft: z.boolean().default(false),
});
export type CreateReleaseRequest = z.input<typeof CreateReleaseRequestSchema>;

/** Drafts: every field; published releases: title, notes and prerelease (ADR-044 §5). */
export const UpdateReleaseRequestSchema = z
  .strictObject({
    tagName: ReleaseTagSchema.optional(),
    target: RefSchema.optional(),
    title: ReleaseTitleSchema.optional(),
    notes: ReleaseNotesSchema.optional(),
    prerelease: z.boolean().optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'no_change');
export type UpdateReleaseRequest = z.input<typeof UpdateReleaseRequestSchema>;

export const ReleaseTagParamSchema = ReleaseTagSchema;

export const GenerateNotesRequestSchema = z.strictObject({
  tagName: ReleaseTagSchema,
  /** the commit the release will point to when the tag does not exist yet */
  target: RefSchema.optional(),
  /** defaults to the previous SemVer tag */
  previousTag: TagNameSchema.optional(),
});
export type GenerateNotesRequest = z.input<typeof GenerateNotesRequestSchema>;

export const GeneratedNotesSchema = z.object({
  previousTag: z.string().nullable(),
  markdown: z.string(),
  commitCount: z.number().int(),
  pullRequestCount: z.number().int(),
  /** the range or one of the lists was cut */
  truncated: z.boolean(),
});
export type GeneratedNotes = z.infer<typeof GeneratedNotesSchema>;

// ---------------------------------------------------------------- archives

export const ARCHIVE_FORMATS = ['zip', 'tar.gz'] as const;
export const ArchiveFormatSchema = z.enum(ARCHIVE_FORMATS);
export type ArchiveFormat = z.infer<typeof ArchiveFormatSchema>;

export const ArchiveQuerySchema = z.strictObject({
  ref: RefSchema,
  format: ArchiveFormatSchema.default('zip'),
});
export type ArchiveQuery = z.input<typeof ArchiveQuerySchema>;

/** `<repo>-<ref>` with "/" as "-": the archive's top directory and file name (ADR-044 §8). */
export function archiveBaseName(repo: string, ref: string): string {
  return `${repo}-${ref.replace(/\//g, '-')}`;
}

/** Same-origin download URL the web links to. */
export function archiveUrl(namespace: string, repo: string, ref: string, format: ArchiveFormat): string {
  const q = new URLSearchParams({ ref, format });
  return `/api/v1/repos/${encodeURIComponent(namespace)}/${encodeURIComponent(repo)}/download?${q.toString()}`;
}
