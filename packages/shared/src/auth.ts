import { z } from 'zod';
import { LocaleSchema } from './locale.js';
import { PasswordInputSchema } from './password.js';

/** API paths (under the /api prefix) used by the web client. */
export const AUTH_PATHS = {
  login: '/api/v1/auth/login',
  logout: '/api/v1/auth/logout',
  session: '/api/v1/auth/session',
  sessions: '/api/v1/auth/sessions',
  passwordReset: '/api/v1/auth/password/reset',
  passwordForgot: '/api/v1/auth/password/forgot',
  features: '/api/v1/auth/features',
  passwordChange: '/api/v1/auth/password/change',
} as const;

export const CSRF_HEADER_NAME = 'X-CSRF-Token';

/** `login` is a username or an e-mail address. Unknown fields are rejected. */
export const LoginRequestSchema = z.strictObject({
  login: z.string().trim().toLowerCase().min(1).max(254),
  password: PasswordInputSchema,
});
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

export const LoginStatusSchema = z.enum(['ACTIVE', 'MFA_REQUIRED', 'MFA_ENROLLMENT_REQUIRED']);
export type LoginStatus = z.infer<typeof LoginStatusSchema>;

export const LoginResponseSchema = z.object({ status: LoginStatusSchema });
export type LoginResponse = z.infer<typeof LoginResponseSchema>;

export const SystemRoleSchema = z.enum(['ADMIN', 'AUDITOR', 'PROJECT_MANAGER', 'USER']);
export type SystemRole = z.infer<typeof SystemRoleSchema>;

export const SessionStateSchema = z.enum(['MFA_PENDING', 'MFA_ENROLLMENT', 'ACTIVE']);

/** GET /auth/session: who am I, and the CSRF token for this session. */
export const SessionInfoSchema = z.object({
  user: z.object({
    id: z.uuid(),
    username: z.string(),
    displayName: z.string(),
    email: z.string(),
    systemRole: SystemRoleSchema,
    mfaEnabled: z.boolean(),
    /** MFA is mandatory for this user (ADMIN/AUDITOR, unless switched off in development, ADR-052). */
    mfaRequired: z.boolean(),
    /** Two-step verification exists on this installation (MFA_ENABLED, ADR-061); false hides every MFA control. */
    mfaAvailable: z.boolean().default(true),
    /** interface language chosen on the account (ADR-084); null = none chosen */
    locale: LocaleSchema.nullable().default(null),
  }),
  session: z.object({
    id: z.uuid(),
    state: SessionStateSchema,
    idleExpiresAt: z.iso.datetime(),
    absoluteExpiresAt: z.iso.datetime(),
  }),
  csrfToken: z.string(),
  /** Installation features the interface shows or hides. */
  features: z.object({ codeSearch: z.boolean() }).default({ codeSearch: true }),
});
export type SessionInfo = z.infer<typeof SessionInfoSchema>;

/** GET /auth/sessions: the user's live sessions. */
export const SessionListItemSchema = z.object({
  id: z.uuid(),
  state: SessionStateSchema,
  current: z.boolean(),
  ip: z.string().nullable(),
  userAgent: z.string().nullable(),
  createdAt: z.iso.datetime(),
  lastSeenAt: z.iso.datetime(),
});
export type SessionListItem = z.infer<typeof SessionListItemSchema>;

export const UuidParamSchema = z.uuid();

/** POST /auth/password/reset: completes an activation or reset link. */
export const PasswordResetRequestSchema = z.strictObject({
  token: z.string().min(1).max(128),
  newPassword: PasswordInputSchema,
});
export type PasswordResetRequest = z.infer<typeof PasswordResetRequestSchema>;

/** "Forgot password" (ADR-048 §5): user name or e-mail; the answer is always 202. */
export const ForgotPasswordRequestSchema = z.strictObject({
  login: z.string().trim().toLowerCase().min(1).max(254),
});
export type ForgotPasswordRequest = z.infer<typeof ForgotPasswordRequestSchema>;

/** GET /auth/features: what the sign-in page may offer. */
export const AuthFeaturesSchema = z.object({ passwordResetByEmail: z.boolean() });
export type AuthFeatures = z.infer<typeof AuthFeaturesSchema>;
