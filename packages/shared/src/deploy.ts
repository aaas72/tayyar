import { z } from 'zod';
import { RefSchema } from './git.js';

/**
 * "Connect a server" (ADR-082): a server pulls a branch of one repository with a
 * read-only deploy token and reports what it deployed. The maintainer gets a
 * one-time command, runs it once on the server, and from then on every change
 * of the branch reaches the server within about a minute.
 */
export const DEPLOY_PATHS = {
  /** GET <connect>/<code>: the install script; POST <connect>/exchange: code → token */
  connect: '/api/v1/deploy/connect',
  /** POST, deploy token: what the server deployed */
  report: '/api/v1/deploy/report',
} as const;
/** `<repo api>/deploy-targets`: GET list, POST `/link` a one-time command, DELETE `/<id>` revoke. */
export const deployTargetsPath = (fullName: string): string => `/api/v1/repos/${fullName}/deploy-targets`;

export const DEPLOY_LINK_TTL_MINUTES = 10;
export const DEPLOY_TARGETS_MAX = 20;

/** 144 random bits, base64url. */
export const DeployLinkCodeSchema = z.string().regex(/^[A-Za-z0-9_-]{24}$/);
/** Host name of the server, already reduced to safe characters by the script. */
export const DeployHostSchema = z.string().regex(/^[A-Za-z0-9._-]{0,48}$/);
/** Absolute directory on the server: plain characters only, no `..`. */
export const DeployDirectorySchema = z
  .string()
  .trim()
  .regex(/^\/[A-Za-z0-9._\-/]{1,200}$/, 'deploy_directory_format')
  .refine((p) => !p.split('/').includes('..') && p !== '/', 'deploy_directory_invalid');
/** One line run in the directory after every update (e.g. `npm ci && npm run build`); empty = nothing. */
export const DeployCommandSchema = z
  .string()
  .trim()
  .max(500)
  .regex(/^[^\r\n\0]*$/, 'deploy_command_single_line');

export const CreateDeployLinkRequestSchema = z.strictObject({
  branch: RefSchema,
  directory: DeployDirectorySchema,
  command: DeployCommandSchema.default(''),
});
export type CreateDeployLinkRequest = z.infer<typeof CreateDeployLinkRequestSchema>;

export const DeployLinkSchema = z.object({
  /** `curl -fsSL <url> | sh`, ready to copy */
  command: z.string(),
  url: z.string(),
  expiresAt: z.iso.datetime(),
});
export type DeployLink = z.infer<typeof DeployLinkSchema>;

export const DeployLinkExchangeRequestSchema = z.strictObject({
  code: DeployLinkCodeSchema,
  host: DeployHostSchema.default(''),
});
export type DeployLinkExchangeRequest = z.infer<typeof DeployLinkExchangeRequestSchema>;

export const DeployStatusSchema = z.enum(['SUCCESS', 'FAILURE']);
export type DeployStatus = z.infer<typeof DeployStatusSchema>;
/** Why a deployment failed, as the server's script names it. */
export const DeployFailureSchema = z.enum(['fetch_failed', 'checkout_failed', 'command_failed']);
export type DeployFailure = z.infer<typeof DeployFailureSchema>;

export const DeployReportRequestSchema = z.strictObject({
  sha: z.string().regex(/^[0-9a-f]{40}$|^[0-9a-f]{64}$/),
  status: z.enum(['success', 'failure']),
  reason: DeployFailureSchema.optional(),
});
export type DeployReportRequest = z.infer<typeof DeployReportRequestSchema>;

export const DeployTargetSchema = z.object({
  id: z.uuid(),
  /** the server's host name */
  name: z.string(),
  branch: z.string(),
  directory: z.string(),
  /** whether a command runs after an update (its text stays on the server and with the maintainers) */
  command: z.string(),
  /** first characters of the token, e.g. tyrd_Ab3dE6gH */
  prefix: z.string(),
  createdAt: z.iso.datetime(),
  createdBy: z.string().nullable(),
  /** the server last asked for the branch (it asks every minute) */
  lastSeenAt: z.iso.datetime().nullable(),
  lastDeployedAt: z.iso.datetime().nullable(),
  lastDeployedSha: z.string().nullable(),
  lastStatus: DeployStatusSchema.nullable(),
  lastFailure: DeployFailureSchema.nullable(),
});
export type DeployTarget = z.infer<typeof DeployTargetSchema>;
export const DeployTargetListSchema = z.object({ items: z.array(DeployTargetSchema) });
export type DeployTargetList = z.infer<typeof DeployTargetListSchema>;

/** A server that has not asked for this long is shown as not connected. */
export const DEPLOY_OFFLINE_MINUTES = 10;
