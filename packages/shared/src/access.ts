import { z } from 'zod';
import { ReasonSchema, UserStatusSchema } from './admin.js';
import { RESERVED_NAMES, USERNAME_PATTERN, UsernameSchema } from './identity.js';

/** Phase 3 (ADR-038): projects, memberships, repository collaborators. */
export const PROJECT_PATHS = { projects: '/api/v1/projects' } as const;
export const REPO_PATHS = { repos: '/api/v1/repos', templates: '/api/v1/repo-templates' } as const;
export const USER_DIRECTORY_PATH = '/api/v1/users';

export const ProjectRoleSchema = z.enum(['OWNER', 'MAINTAINER', 'DEVELOPER', 'REPORTER']);
export type ProjectRole = z.infer<typeof ProjectRoleSchema>;
/** Collaborators are never OWNER: the personal owner is the namespace user. */
export const CollaboratorRoleSchema = z.enum(['MAINTAINER', 'DEVELOPER', 'REPORTER']);
export type CollaboratorRole = z.infer<typeof CollaboratorRoleSchema>;

/** Project slugs share the URL space with usernames, hence the same rule (ADR-038 §6). */
export const ProjectSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(USERNAME_PATTERN, 'project_slug_invalid')
  .refine((v) => !v.includes('--'), 'project_slug_double_hyphen')
  .refine((v) => !RESERVED_NAMES.has(v), 'name_reserved');

/** GIT_ENGINE_DESIGN §5 plus no "..": only for lookups, never a file path. */
export const REPO_SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9._-]{0,98}[a-z0-9])?$/;
export const RepoSlugSchema = z
  .string()
  .regex(REPO_SLUG_PATTERN)
  .refine((v) => !v.endsWith('.git') && !v.includes('..'));

/** Route parameters: lookups only; anything malformed is simply "not found". */
export const NamespacePathParamSchema = z.string().max(64);

export const CreateProjectRequestSchema = z.strictObject({
  slug: ProjectSlugSchema,
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(1000).optional(),
  /** first OWNER; defaults to the creator (ADR-038 §2) */
  ownerUsername: UsernameSchema.optional(),
});
export type CreateProjectRequest = z.infer<typeof CreateProjectRequestSchema>;

export const ListQuerySchema = z.strictObject({
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});

/** What the caller may do; the UI only mirrors it, the API decides. */
export const AccessInfoSchema = z.object({
  role: ProjectRoleSchema.nullable(),
  /** visible through ADMIN/AUDITOR, not through membership */
  viaSystemRole: z.boolean(),
  permissions: z.array(z.string()),
  /** usable only with a reason (ADMIN, audited as an override) */
  overridePermissions: z.array(z.string()),
});
export type AccessInfo = z.infer<typeof AccessInfoSchema>;

export const ProjectSchema = z.object({
  id: z.uuid(),
  slug: z.string(),
  name: z.string(),
  description: z.string(),
  createdAt: z.iso.datetime(),
  access: AccessInfoSchema,
});
export type Project = z.infer<typeof ProjectSchema>;

export const ProjectListItemSchema = ProjectSchema.omit({ access: true }).extend({
  role: ProjectRoleSchema.nullable(),
  /** repositories that are not deleted, and members (ADR-055 §2) */
  repoCount: z.number().int(),
  memberCount: z.number().int(),
});
export type ProjectListItem = z.infer<typeof ProjectListItemSchema>;
export const ProjectListSchema = z.object({
  items: z.array(ProjectListItemSchema),
  page: z.number(),
  pageSize: z.number(),
  total: z.number(),
});
export type ProjectList = z.infer<typeof ProjectListSchema>;

export const MemberSchema = z.object({
  userId: z.uuid(),
  username: z.string(),
  displayName: z.string(),
  status: UserStatusSchema,
  role: ProjectRoleSchema,
  grantedAt: z.iso.datetime(),
});
export type Member = z.infer<typeof MemberSchema>;

/** `reason` only when an ADMIN manages a resource they do not belong to. */
export const AddMemberRequestSchema = z.strictObject({
  username: UsernameSchema,
  role: ProjectRoleSchema,
  reason: ReasonSchema.optional(),
});
export type AddMemberRequest = z.infer<typeof AddMemberRequestSchema>;
export const AddCollaboratorRequestSchema = AddMemberRequestSchema.extend({ role: CollaboratorRoleSchema });
export type AddCollaboratorRequest = z.infer<typeof AddCollaboratorRequestSchema>;

export const ChangeMemberRoleRequestSchema = z.strictObject({ role: ProjectRoleSchema, reason: ReasonSchema.optional() });
export type ChangeMemberRoleRequest = z.infer<typeof ChangeMemberRoleRequestSchema>;
export const ChangeCollaboratorRoleRequestSchema = ChangeMemberRoleRequestSchema.extend({ role: CollaboratorRoleSchema });
export type ChangeCollaboratorRoleRequest = z.infer<typeof ChangeCollaboratorRoleRequestSchema>;

/** DELETE may come without a body (no Content-Type → undefined). */
export const RemoveMemberRequestSchema = z.strictObject({ reason: ReasonSchema.optional() }).optional();
export type RemoveMemberRequest = z.infer<typeof RemoveMemberRequestSchema>;

/** ADR-065 §1: MEMBERS = whoever can read it; EVERYONE = a company-wide template (system ADMIN). */
export const TemplateScopeSchema = z.enum(['MEMBERS', 'EVERYONE']);
export type TemplateScope = z.infer<typeof TemplateScopeSchema>;

export const RepositorySchema = z.object({
  id: z.uuid(),
  namespace: z.string(),
  namespaceKind: z.enum(['USER', 'PROJECT']),
  slug: z.string(),
  fullName: z.string(),
  description: z.string(),
  defaultBranch: z.string(),
  isArchived: z.boolean(),
  isEmpty: z.boolean(),
  createdAt: z.iso.datetime(),
  /** last accepted push or merge; null while nothing was pushed */
  pushedAt: z.iso.datetime().nullable(),
  access: AccessInfoSchema,
  /** ADR-040 §13; ssh null when the platform has no SSH address configured. */
  cloneUrls: z.object({ https: z.string(), ssh: z.string().nullable() }),
  /** open issues (ADR-058 §12, the menu's counter); only on a single repository's view */
  openIssues: z.number().int().optional(),
  /** open dependency alerts (ADR-074 §9, the "Security" tab's counter); only on a single repository's view */
  openSecurityAlerts: z.number().int().optional(),
  /** push secret scanning (ADR-064 §4); only on a single repository's view */
  secretScanEnabled: z.boolean().optional(),
  /** ADR-065 §1; null = not a template. Optional for older fixtures; the API always sends it. */
  templateScope: TemplateScopeSchema.nullable().optional(),
  /** ADR-066 §10: address of the live Pages site (null: none, stopped or Pages off); only on a single repository's view */
  pagesUrl: z.string().nullable().optional(),
});
export type Repository = z.infer<typeof RepositorySchema>;

export const RepositoryListItemSchema = RepositorySchema.omit({ access: true, cloneUrls: true, pagesUrl: true });
export type RepositoryListItem = z.infer<typeof RepositoryListItemSchema>;
export const RepositoryListSchema = z.object({
  items: z.array(RepositoryListItemSchema),
  page: z.number(),
  pageSize: z.number(),
  total: z.number(),
});
export type RepositoryList = z.infer<typeof RepositoryListSchema>;

/** GET /v1/repo-templates (ADR-065 §6): templates the caller may start a repository from. */
export const RepoTemplateSchema = z.object({
  fullName: z.string(),
  description: z.string(),
  scope: TemplateScopeSchema,
  defaultBranch: z.string(),
  pushedAt: z.iso.datetime().nullable(),
});
export type RepoTemplate = z.infer<typeof RepoTemplateSchema>;

export const DirectoryQuerySchema = z.strictObject({ q: z.string().trim().min(1).max(64) });
export const DirectoryUserSchema = z.object({ id: z.uuid(), username: z.string(), displayName: z.string() });
export type DirectoryUser = z.infer<typeof DirectoryUserSchema>;
