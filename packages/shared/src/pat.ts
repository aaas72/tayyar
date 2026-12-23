import { z } from 'zod';

export const PAT_PATHS = { tokens: '/api/v1/auth/tokens' } as const;

/**
 * SECURITY_ARCHITECTURE §5.4. `api:*` is for the REST API (Phase 2),
 * `repository:*` for Git over HTTPS (Phase 5, ADR-040 §3); neither family
 * opens the other. A write scope includes the read scope of its family.
 */
export const PatScopeSchema = z.enum(['api:read', 'api:write', 'repository:read', 'repository:write']);
export type PatScope = z.infer<typeof PatScopeSchema>;

export const PAT_MAX_DAYS = 365;

export const CreatePatRequestSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  scopes: z
    .array(PatScopeSchema)
    .min(1)
    .refine((s) => new Set(s).size === s.length, 'pat_scope_duplicate'),
  /** Expiry is mandatory, at most a year. */
  expiresInDays: z.number().int().min(1).max(PAT_MAX_DAYS),
});
export type CreatePatRequest = z.infer<typeof CreatePatRequestSchema>;

export const PatSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  /** First characters only, e.g. tyrp_Ab3dE6gH */
  prefix: z.string(),
  scopes: z.array(PatScopeSchema),
  expiresAt: z.iso.datetime(),
  lastUsedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
});
export type Pat = z.infer<typeof PatSchema>;

/** The token value appears here once and never again. */
export const CreatePatResponseSchema = z.object({ token: z.string().startsWith('tyrp_'), pat: PatSchema });
export type CreatePatResponse = z.infer<typeof CreatePatResponseSchema>;

/** GET /api/v1/user: the caller (session or PAT with api:read). */
export const CurrentUserSchema = z.object({
  id: z.uuid(),
  username: z.string(),
  displayName: z.string(),
  email: z.string(),
  systemRole: z.enum(['ADMIN', 'AUDITOR', 'PROJECT_MANAGER', 'USER']),
});
export type CurrentUser = z.infer<typeof CurrentUserSchema>;
