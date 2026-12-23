import { z } from 'zod';
import { ListQuerySchema, REPO_SLUG_PATTERN, TemplateScopeSchema } from './access.js';
import { ReasonSchema } from './admin.js';
import { BranchNameSchema, RefSchema, RepoPathSchema } from './git.js';
import { USERNAME_PATTERN } from './identity.js';

/** Phase 4 (ADR-039): repository lifecycle and browsing. */
export const NAMESPACE_PATHS = { creatable: '/api/v1/namespaces/creatable' } as const;
export const ADMIN_REPO_PATHS = { deleted: '/api/v1/admin/repos/deleted', admin: '/api/v1/admin/repos' } as const;
/** Public raw file URL prefix; Next.js (dev) and Nginx map it to the API (ADR-020). */
export const RAW_PREFIX = '/raw';

export const RepoDescriptionSchema = z.string().trim().max(1000);

const RepoSlugInputSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(REPO_SLUG_PATTERN, 'repo_slug_invalid')
  .refine((v) => !v.endsWith('.git'), 'repo_slug_git_suffix')
  .refine((v) => !v.includes('..'), 'repo_slug_double_dot');

/** Starter .gitignore files (ADR-065 §5); the contents live in the API. */
export const GitignoreTemplateSchema = z.enum(['node', 'python']);
export type GitignoreTemplate = z.infer<typeof GitignoreTemplateSchema>;
export const GITIGNORE_TEMPLATE_LABELS: Record<GitignoreTemplate, string> = { node: 'Node.js (Next.js, Vite, React)', python: 'Python' };

/** A template's full name, "<namespace>/<repo>". */
export const TemplateNameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(140)
  .refine((v) => {
    const [ns, repo, ...rest] = v.split('/');
    return rest.length === 0 && ns !== undefined && repo !== undefined && USERNAME_PATTERN.test(ns) && REPO_SLUG_PATTERN.test(repo);
  }, 'template_name_invalid');

export const CreateRepositoryRequestSchema = z.strictObject({
  slug: RepoSlugInputSchema,
  description: RepoDescriptionSchema.optional(),
  defaultBranch: BranchNameSchema.default('main'),
  /** platform writes the first commit with a README (ADR-039 §1) */
  initReadme: z.boolean().default(false),
  /** a starter .gitignore in the same first commit (ADR-065 §5) */
  gitignore: GitignoreTemplateSchema.optional(),
  /** "<namespace>/<repo>": start from this template's default branch (ADR-065 §2) */
  template: TemplateNameSchema.optional(),
}).refine((v) => !v.template || (!v.initReadme && !v.gitignore), { message: 'template_with_starter_files', path: ['template'] });
export type CreateRepositoryRequest = z.input<typeof CreateRepositoryRequestSchema>;

/** At least one field; defaultBranch must name an existing branch (Phase 5); secretScanEnabled: ADR-064 §4; templateScope: ADR-065 §1. */
export const UpdateRepositoryRequestSchema = z
  .strictObject({
    description: RepoDescriptionSchema.optional(),
    defaultBranch: BranchNameSchema.optional(),
    secretScanEnabled: z.boolean().optional(),
    /** ADR-065 §1: null = not a template; EVERYONE only by a system ADMIN */
    templateScope: TemplateScopeSchema.nullable().optional(),
  })
  .refine(
    (v) => v.description !== undefined || v.defaultBranch !== undefined || v.secretScanEnabled !== undefined || v.templateScope !== undefined,
    'change_field_required',
  );
export type UpdateRepositoryRequest = z.infer<typeof UpdateRepositoryRequestSchema>;

/** Archive, unarchive, delete: a reason only for an ADMIN override. Body may be absent. */
export const ReasonOnlyRequestSchema = z.strictObject({ reason: ReasonSchema.optional() }).optional();
export type ReasonOnlyRequest = z.infer<typeof ReasonOnlyRequestSchema>;

export const TransferRepositoryRequestSchema = z.strictObject({
  namespace: z.string().trim().toLowerCase().regex(USERNAME_PATTERN, 'transfer_target_invalid'),
  reason: ReasonSchema.optional(),
});
export type TransferRepositoryRequest = z.infer<typeof TransferRepositoryRequestSchema>;

export const RestoreRepositoryRequestSchema = z.strictObject({ reason: ReasonSchema });
/** ADR-065 §1: an ADMIN sets the template scope from administration, member or not, always with a reason. */
export const AdminTemplateScopeRequestSchema = z.strictObject({ scope: TemplateScopeSchema.nullable(), reason: ReasonSchema });
export type AdminTemplateScopeRequest = z.infer<typeof AdminTemplateScopeRequestSchema>;
export const adminTemplatePath = (fullName: string) => `${ADMIN_REPO_PATHS.admin}/${fullName}/template`;
export type RestoreRepositoryRequest = z.infer<typeof RestoreRepositoryRequestSchema>;

export const RepoListQuerySchema = ListQuerySchema.extend({
  namespace: z.string().trim().toLowerCase().regex(USERNAME_PATTERN).optional(),
});

export const CreatableNamespaceSchema = z.object({
  path: z.string(),
  kind: z.enum(['USER', 'PROJECT']),
  /** display name of the user or project */
  name: z.string(),
});
export type CreatableNamespace = z.infer<typeof CreatableNamespaceSchema>;

// --- Browsing ------------------------------------------------------------------

export const BrowseQuerySchema = z.strictObject({ ref: RefSchema, path: RepoPathSchema });
export type BrowseQuery = z.input<typeof BrowseQuerySchema>;

export const RefEntrySchema = z.object({ name: z.string(), oid: z.string() });
export const RefsSchema = z.object({
  defaultBranch: z.string(),
  branches: z.array(RefEntrySchema),
  tags: z.array(RefEntrySchema),
});
export type Refs = z.infer<typeof RefsSchema>;

export const CommitSummarySchema = z.object({
  oid: z.string(),
  subject: z.string(),
  authorName: z.string(),
  authoredAt: z.string(),
});
export type CommitSummary = z.infer<typeof CommitSummarySchema>;

export const EntryKindSchema = z.enum(['tree', 'blob', 'symlink', 'submodule']);
export type EntryKind = z.infer<typeof EntryKindSchema>;

export const TreeEntrySchema = z.object({
  name: z.string(),
  /** repository-relative path */
  path: z.string(),
  kind: EntryKindSchema,
  mode: z.string(),
  oid: z.string(),
  size: z.number().nullable(),
});
export type TreeEntry = z.infer<typeof TreeEntrySchema>;

export const TreeSchema = z.object({
  ref: z.string(),
  commit: CommitSummarySchema,
  path: z.string(),
  entries: z.array(TreeEntrySchema),
  /** more entries than the listing limit */
  truncated: z.boolean(),
});
export type Tree = z.infer<typeof TreeSchema>;

/**
 * text: `content` holds the file; binary/too_large: download from raw;
 * image: shown from raw (PNG/JPEG/GIF/WebP by content); symlink: `content`
 * is the target; submodule: `content` is the commit id.
 */
export const BlobDisplaySchema = z.enum(['text', 'binary', 'image', 'too_large', 'symlink', 'submodule']);
export type BlobDisplay = z.infer<typeof BlobDisplaySchema>;

export const BlobSchema = z.object({
  ref: z.string(),
  commitOid: z.string(),
  path: z.string(),
  name: z.string(),
  oid: z.string(),
  size: z.number().nullable(),
  display: BlobDisplaySchema,
  content: z.string().nullable(),
});
export type Blob = z.infer<typeof BlobSchema>;

export const ReadmeSchema = z.object({
  path: z.string(),
  name: z.string(),
  markdown: z.boolean(),
  /** null when larger than the view limit */
  content: z.string().nullable(),
});
export type Readme = z.infer<typeof ReadmeSchema>;

// --- Trash (ADMIN) ---------------------------------------------------------------

export const DeletedRepositorySchema = z.object({
  id: z.uuid(),
  fullName: z.string(),
  description: z.string(),
  deletedAt: z.iso.datetime(),
  /** permanent deletion by the hourly job (30 days, ADR-039 §2) */
  purgeAfter: z.iso.datetime(),
});
export type DeletedRepository = z.infer<typeof DeletedRepositorySchema>;

export const UpdateProjectRequestSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(100).optional(),
    description: z.string().trim().max(1000).optional(),
  })
  .refine((v) => v.name !== undefined || v.description !== undefined, 'change_field_required');
export type UpdateProjectRequest = z.infer<typeof UpdateProjectRequestSchema>;
