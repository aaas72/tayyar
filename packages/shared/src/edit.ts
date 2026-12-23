import { z } from 'zod';
import { BranchNameSchema, isObjectId, normalizeRepoPath } from './git.js';
import type { Locale } from './locale.js';

/**
 * Browser file editing and upload (ADR-067). The API applies these rules
 * before anything reaches `git`; the web uses them for hints only.
 */

/** Defaults of WEB_COMMIT_MAX_FILE_BYTES, WEB_COMMIT_MAX_BYTES, WEB_COMMIT_MAX_FILES (§8). */
export const WEB_COMMIT_DEFAULTS = { fileBytes: 10 * 1024 * 1024, totalBytes: 25 * 1024 * 1024, files: 100 } as const;

const SEGMENT_MAX_BYTES = 255;
const CONTROL = /[\x00-\x1f\x7f]/;
const bytes = (v: string) => new TextEncoder().encode(v).length;
/** code points HFS+ ignores in names (git's is_hfs_dotgit list) */
const HFS_IGNORABLE = /[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/g;

/**
 * Names a checkout treats as `.git` or `.gitmodules` (git's fsck rules for
 * pushes, which a web commit does not pass through): any case, with
 * characters HFS+ ignores, with trailing dots and spaces or an NTFS stream
 * (`.git::$INDEX_ALLOCATION`) Windows drops, and the NTFS short names.
 * `.gitmodules` is kept off web commits altogether: git checks its content
 * on push (submodule names and URLs that run commands on clone).
 */
function gitSpecial(part: string): boolean {
  const p = part.replace(HFS_IGNORABLE, '').toLowerCase();
  return /^\.git(?:modules)?[. ]*(?::.*)?$/.test(p) || /^(?:git|gitmod|gi7eba)~\d+$/.test(p);
}

/**
 * A path a web commit may write (§7): a valid repository path (relative, no
 * empty, "." or ".." parts, at most 4096 bytes), not the root, no part a
 * checkout reads as `.git` or `.gitmodules` (gitSpecial), no control
 * characters, no backslash, parts at most 255 bytes. Returns the normalized
 * path or null.
 */
export function writablePath(path: string): string | null {
  if (path.endsWith('/')) return null;
  const normalized = normalizeRepoPath(path);
  if (!normalized) return null;
  if (CONTROL.test(normalized) || normalized.includes('\\')) return null;
  const parts = normalized.split('/');
  if (parts.some((p) => gitSpecial(p) || bytes(p) > SEGMENT_MAX_BYTES)) return null;
  return normalized;
}

export const WritablePathSchema = z
  .string()
  .min(1)
  .max(4096)
  .transform((v, ctx) => {
    const path = writablePath(v);
    if (path === null) {
      ctx.addIssue({ code: 'custom', message: 'invalid_path' });
      return z.NEVER;
    }
    return path;
  });

/**
 * put: write a file (create or replace); with `from`, the file moves from
 * there (rename; `from` is removed). delete: remove a file. Contents are
 * UTF-8 text or base64 (uploads, any bytes).
 */
export const FileChangeSchema = z.discriminatedUnion('op', [
  z.strictObject({
    op: z.literal('put'),
    path: WritablePathSchema,
    from: WritablePathSchema.optional(),
    /** a new file: refused (409 path_exists) when something is already there */
    create: z.boolean().optional(),
    encoding: z.enum(['utf8', 'base64']),
    content: z.string(),
  }),
  z.strictObject({ op: z.literal('delete'), path: WritablePathSchema }),
]);
export type FileChange = z.infer<typeof FileChangeSchema>;

const OidSchema = z.string().refine(isObjectId, 'invalid_oid');

/** Where the commit goes (§3): the branch itself, or a new branch with a pull request into it. */
export const CommitTargetSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('direct') }),
  z.strictObject({ kind: z.literal('branch'), branch: BranchNameSchema }),
]);
export type CommitTarget = z.infer<typeof CommitTargetSchema>;

export const WebCommitRequestSchema = z
  .strictObject({
    /** the branch the editor shows */
    branch: BranchNameSchema,
    /** its head when the editor opened; null = the branch did not exist (empty repository) */
    baseOid: OidSchema.nullable(),
    message: z.string().trim().min(1, 'commit_message_required').max(500),
    description: z.string().max(10_000).default(''),
    changes: z.array(FileChangeSchema).min(1).max(1_000),
    target: CommitTargetSchema,
  })
  .superRefine((v, ctx) => {
    // every path is touched once: written, deleted or moved away
    const seen = new Set<string>();
    const touch = (path: string, at: (string | number)[]) => {
      if (seen.has(path)) ctx.addIssue({ code: 'custom', message: 'duplicate_path', path: at });
      seen.add(path);
    };
    v.changes.forEach((c, i) => {
      touch(c.path, ['changes', i, 'path']);
      if (c.op === 'put' && c.from !== undefined && c.from !== c.path) touch(c.from, ['changes', i, 'from']);
    });
    if (v.target.kind === 'branch' && v.target.branch === v.branch) ctx.addIssue({ code: 'custom', message: 'same_branch', path: ['target', 'branch'] });
  });
export type WebCommitRequest = z.infer<typeof WebCommitRequestSchema>;

export const WebCommitResponseSchema = z.object({
  commit: z.string(),
  branch: z.string(),
  /** the pull request opened for a new branch */
  pullRequest: z.number().int().nullable(),
});
export type WebCommitResponse = z.infer<typeof WebCommitResponseSchema>;

/** Why the editor cannot open a file; it can still be deleted or replaced by an upload. */
export const NotEditableSchema = z.enum(['binary', 'too_large', 'symlink', 'submodule', 'not_utf8']);
export type NotEditable = z.infer<typeof NotEditableSchema>;

/** GET …/edit-context: what the editor and the commit dialog may offer (§2, §3). */
export const EditContextSchema = z.object({
  /** null: the ref is a tag or commit, nothing can be committed */
  branch: z.string().nullable(),
  /** branch head; null for a branch that does not exist yet (empty repository) */
  headOid: z.string().nullable(),
  /** repository.push and not archived */
  canCommit: z.boolean(),
  /** branch protection lets the caller commit to the branch itself */
  directAllowed: z.boolean(),
  directBlocked: z.enum(['pull_request_required', 'push_role']).nullable(),
  /** <username>-patch-<n>, free at the time of asking */
  suggestedBranch: z.string(),
  /** null: a folder, or nothing at that path yet */
  file: z
    .object({
      oid: z.string(),
      size: z.number().int(),
      editable: z.boolean(),
      reason: NotEditableSchema.nullable(),
      eol: z.enum(['lf', 'crlf']),
      /** UTF-8 byte order mark */
      bom: z.boolean(),
      /** the editable text (without BOM, line ends as LF); null when not editable */
      content: z.string().nullable(),
    })
    .nullable(),
  limits: z.object({ fileBytes: z.number().int(), totalBytes: z.number().int(), files: z.number().int() }),
});
export type EditContext = z.infer<typeof EditContextSchema>;

export const EditContextQuerySchema = z.object({
  ref: z.string().min(1).max(255),
  path: z.string().max(4096).default(''),
});

/** Restores a file's line ends and BOM after editing (§9). */
export function encodeEditedText(text: string, file: { eol: 'lf' | 'crlf'; bom: boolean } | null): string {
  const lf = text.replace(/\r\n?/g, '\n');
  const body = file?.eol === 'crlf' ? lf.replace(/\n/g, '\r\n') : lf;
  return file?.bom ? `﻿${body}` : body;
}

export type CommitMessageKind = 'update' | 'create' | 'delete' | 'move' | 'upload';

/**
 * The dialog's default message, in the language of the person committing:
 * "kurulum.md güncellendi" / "Update kurulum.md" and friends.
 */
export function defaultCommitMessage(kind: CommitMessageKind, name: string, count = 1, locale: Locale = 'tr'): string {
  if (locale === 'en') return englishCommitMessage(kind, name, count);
  switch (kind) {
    case 'update':
      return `${name} güncellendi`;
    case 'create':
      return `${name} oluşturuldu`;
    case 'delete':
      return `${name} silindi`;
    case 'move':
      return `${name} taşındı`;
    case 'upload':
      return count === 1 ? `${name} yüklendi` : `${count} dosya yüklendi`;
  }
}

/** GitHub-style imperative messages: "Update README.md", "Upload 3 files". */
function englishCommitMessage(kind: CommitMessageKind, name: string, count: number): string {
  switch (kind) {
    case 'update':
      return `Update ${name}`;
    case 'create':
      return `Create ${name}`;
    case 'delete':
      return `Delete ${name}`;
    case 'move':
      return `Move ${name}`;
    case 'upload':
      return count === 1 ? `Upload ${name}` : `Upload ${count} files`;
  }
}
