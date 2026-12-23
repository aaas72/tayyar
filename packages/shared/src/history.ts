import { z } from 'zod';
import { RefSchema, RepoPathSchema } from './git.js';

/** History, commits, diffs and compare (Phase 5, ADR-040 §12). */

export const HISTORY_PAGE_SIZE = 50;
/** Commits listed by a compare at most. */
export const COMPARE_COMMIT_LIMIT = 250;
/** Diff limits (ADR-040 §12): files listed, lines rendered, patch bytes read. */
export const DIFF_LIMITS = { files: 300, lines: 5_000, bytes: 2 * 1024 * 1024 } as const;

export const CommitListQuerySchema = z.strictObject({
  /** Defaults to the default branch. */
  ref: RefSchema.optional(),
  path: RepoPathSchema,
  /** Opaque, from nextCursor. */
  cursor: z.string().max(200).optional(),
});
export type CommitListQuery = z.input<typeof CommitListQuerySchema>;

/** Full or abbreviated (≥ 7) lower-case commit id. */
export const CommitIdParamSchema = z.string().regex(/^[0-9a-f]{7,64}$/, 'invalid_commit');

export const CompareQuerySchema = z.strictObject({ base: RefSchema, head: RefSchema });
export type CompareQuery = z.input<typeof CompareQuerySchema>;

export const CommitSchema = z.object({
  oid: z.string(),
  parents: z.array(z.string()),
  subject: z.string(),
  authorName: z.string(),
  authorEmail: z.string(),
  authoredAt: z.string(),
  committerName: z.string(),
  committerEmail: z.string(),
  committedAt: z.string(),
});
export type Commit = z.infer<typeof CommitSchema>;

export const CommitListSchema = z.object({
  ref: z.string(),
  path: z.string(),
  commits: z.array(CommitSchema),
  nextCursor: z.string().nullable(),
});
export type CommitList = z.infer<typeof CommitListSchema>;

export const DiffLineSchema = z.object({
  kind: z.enum(['context', 'add', 'delete', 'no-newline']),
  oldLine: z.number().int().nullable(),
  newLine: z.number().int().nullable(),
  text: z.string(),
});
export type DiffLine = z.infer<typeof DiffLineSchema>;

export const DiffHunkSchema = z.object({ header: z.string(), lines: z.array(DiffLineSchema) });
export type DiffHunk = z.infer<typeof DiffHunkSchema>;

export const DiffFileStatusSchema = z.enum(['added', 'deleted', 'modified', 'renamed', 'copied', 'type_changed']);
export type DiffFileStatus = z.infer<typeof DiffFileStatusSchema>;

/** Why a file's changes are not shown: binary, past the line limit, or the whole patch was too large. */
export const DiffCollapsedSchema = z.enum(['binary', 'too_many_lines', 'too_large']).nullable();

export const DiffFileSchema = z.object({
  status: DiffFileStatusSchema,
  oldPath: z.string().nullable(),
  newPath: z.string().nullable(),
  oldMode: z.string(),
  newMode: z.string(),
  /** Rename/copy similarity in percent. */
  similarity: z.number().int().nullable(),
  additions: z.number().int(),
  deletions: z.number().int(),
  binary: z.boolean(),
  hunks: z.array(DiffHunkSchema),
  collapsed: DiffCollapsedSchema,
});
export type DiffFile = z.infer<typeof DiffFileSchema>;

export const DiffSchema = z.object({
  files: z.array(DiffFileSchema),
  /** All changed files, also those past the limit. */
  fileCount: z.number().int(),
  additions: z.number().int(),
  deletions: z.number().int(),
  /** More than DIFF_LIMITS.files files: only the first ones are listed. */
  truncated: z.boolean(),
});
export type Diff = z.infer<typeof DiffSchema>;

export const CommitDetailSchema = z.object({
  commit: CommitSchema.extend({ message: z.string() }),
  diff: DiffSchema,
});
export type CommitDetail = z.infer<typeof CommitDetailSchema>;

export const CompareSchema = z.object({
  base: z.object({ ref: z.string(), oid: z.string() }),
  head: z.object({ ref: z.string(), oid: z.string() }),
  /** null: the two have no common history. */
  mergeBase: z.string().nullable(),
  /** Commits in head that are not in base, and the other way round. */
  ahead: z.number().int(),
  behind: z.number().int(),
  /** Oldest first, at most COMPARE_COMMIT_LIMIT (the newest ones). */
  commits: z.array(CommitSchema),
  /** Changes from the merge base to head (three-dot); null without a merge base. */
  diff: DiffSchema.nullable(),
});
export type Compare = z.infer<typeof CompareSchema>;
