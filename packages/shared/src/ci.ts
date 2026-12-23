import { z } from 'zod';
import { LocaleSchema, type Locale } from './locale.js';
import { BranchPatternSchema, matchesBranchPattern } from './protection.js';
import { PagesFolderSchema } from './pages.js';
import { UserRefSchema } from './pull.js';

/**
 * Built-in CI (Phase 12, ADR-060). The configuration lives in the repository
 * at `.tayyar/ci.yml`; the API parses the YAML and validates the plain data
 * with `CiConfigSchema` (§2).
 */

export const CI_CONFIG_PATH = '.tayyar/ci.yml';
export const CI_CONFIG_MAX_BYTES = 64 * 1024;
export const CI_JOBS_MAX = 10;
export const CI_STEPS_MAX = 30;
export const CI_SCRIPT_MAX_BYTES = 16 * 1024;
export const CI_STEP_NAME_MAX = 100;
export const CI_ENV_MAX = 50;
export const CI_ENV_VALUE_MAX = 4096;
export const CI_TIMEOUT_DEFAULT = 30;
export const CI_TIMEOUT_MAX = 60;
export const CI_BRANCH_PATTERNS_MAX = 20;
/** A job's log is cut at this size (§12). */
export const CI_LOG_MAX_BYTES = 4 * 1024 * 1024;
/** Retention (§12): logs, then whole runs (jobs, steps); commit statuses stay. */
export const CI_LOG_RETENTION_DAYS = 30;
export const CI_RUN_RETENTION_DAYS = 90;

/** Environment names the platform sets itself (§5); a configuration cannot. */
export const CI_RESERVED_ENV = /^(TAYYAR_|CI$|HOME$|PATH$)/;

const byteLength = (s: string): number => new TextEncoder().encode(s).length;

export const CiJobNameSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,64}$/, 'ci_job_name_invalid');

/**
 * `image:tag` or `registry.host[:port]/path/image:tag`. A tag is required:
 * an image without one silently becomes "latest" and changes under you.
 */
const IMAGE_RE =
  /^(?:(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*(?::\d{1,5})?\/)?[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*(?:\/[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*)*:[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;

export function isValidImageRef(image: string): boolean {
  return image.length <= 255 && IMAGE_RE.test(image);
}

export const CiImageSchema = z
  .string()
  .trim()
  .refine((v) => v.includes(':') && !v.endsWith(':'), 'ci_image_tag_required')
  .refine(isValidImageRef, 'ci_image_invalid');

/**
 * Allow-list pattern for images (§7): an image reference in which `*`
 * stands for any characters except `/` (`node:22*`, `python:3.*-slim`).
 */
export function isValidImagePattern(pattern: string): boolean {
  if (pattern.length === 0 || pattern.length > 255 || pattern.includes('**')) return false;
  return isValidImageRef(pattern.replace(/\*/g, 'x'));
}

export function matchesImagePattern(pattern: string, image: string): boolean {
  const source = pattern
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('[^/]*');
  return new RegExp(`^${source}$`).test(image);
}

export const CiImagePatternSchema = z
  .string()
  .trim()
  .refine(isValidImagePattern, 'ci_image_pattern_invalid');

/** Images allowed on a new installation (ADR-060 §7); the ADMIN changes them. */
export const CI_DEFAULT_IMAGE_PATTERNS = ['node:20*', 'node:22*', 'node:24*', 'python:3.12*', 'python:3.13*'] as const;

const EnvNameSchema = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/, 'ci_env_name_invalid')
  .refine((v) => !CI_RESERVED_ENV.test(v), 'ci_env_name_reserved');

const EnvSchema = z
  .record(EnvNameSchema, z.union([z.string(), z.number(), z.boolean()]))
  .transform((env) => Object.fromEntries(Object.entries(env).map(([k, v]) => [k, String(v)])))
  .refine((env) => Object.keys(env).length <= CI_ENV_MAX, 'ci_env_too_many')
  .refine((env) => Object.values(env).every((v) => byteLength(v) <= CI_ENV_VALUE_MAX), 'ci_env_value_too_long');

const ScriptSchema = z
  .string()
  .refine((v) => v.trim().length > 0, 'ci_script_empty')
  .refine((v) => byteLength(v) <= CI_SCRIPT_MAX_BYTES, 'ci_script_too_long');

/** A step is `run: <script>` (with an optional name) or just the script. */
const StepSchema = z.union([
  ScriptSchema.transform((run) => ({ name: null as string | null, run })),
  z.strictObject({
    name: z.string().trim().min(1).max(CI_STEP_NAME_MAX).optional(),
    run: ScriptSchema,
  }).transform((s) => ({ name: s.name ?? null, run: s.run })),
]);

const JobSchema = z.strictObject({
  image: CiImageSchema,
  timeout: z.number().int().min(1).max(CI_TIMEOUT_MAX, 'ci_timeout_too_long').optional(),
  env: EnvSchema.optional(),
  steps: z.array(StepSchema).min(1, 'ci_steps_required').max(CI_STEPS_MAX, 'ci_steps_too_many'),
  /** Pages (ADR-066 §6): after the steps succeed, this workspace folder is the site. */
  pages: z.strictObject({ path: PagesFolderSchema }).optional(),
});

const BranchesSchema = z.array(BranchPatternSchema).min(1).max(CI_BRANCH_PATTERNS_MAX);
const TriggerSchema = z
  .union([z.null(), z.strictObject({ branches: BranchesSchema.optional() })])
  .transform((t) => ({ branches: t?.branches ?? ['**'] }));
const TRIGGERS = ['push', 'pull_request'] as const;
export type CiTrigger = (typeof TRIGGERS)[number];

/** `on: push`, `on: [push, pull_request]` or `on: { push: {branches: [...]}, … }`. */
const OnSchema = z
  .union([
    z.enum(TRIGGERS).transform((t) => ({ [t]: null })),
    z.array(z.enum(TRIGGERS)).min(1).transform((ts) => Object.fromEntries(ts.map((t) => [t, null]))),
    z.record(z.string(), z.unknown()),
  ])
  .pipe(
    z.strictObject({
      push: TriggerSchema.optional(),
      pull_request: TriggerSchema.optional(),
    }),
  )
  .refine((on) => on.push !== undefined || on.pull_request !== undefined, 'ci_trigger_required');

export const CiConfigSchema = z
  .strictObject({
    on: OnSchema.optional(),
    env: EnvSchema.optional(),
    jobs: z
      .record(CiJobNameSchema, JobSchema)
      .refine((jobs) => Object.keys(jobs).length >= 1, 'ci_jobs_required')
      .refine((jobs) => Object.keys(jobs).length <= CI_JOBS_MAX, 'ci_jobs_too_many')
      .refine((jobs) => Object.values(jobs).filter((j) => j.pages).length <= 1, 'ci_pages_one_job'),
  })
  .transform((c) => ({
    on: c.on ?? { push: { branches: ['**'] } },
    jobs: Object.entries(c.jobs).map(([name, job]) => ({
      name,
      image: job.image,
      timeoutMinutes: job.timeout ?? CI_TIMEOUT_DEFAULT,
      env: { ...(c.env ?? {}), ...(job.env ?? {}) },
      steps: job.steps,
      /** workspace folder published to Pages ('' = the workspace root), or null */
      pagesPath: job.pages ? job.pages.path : null,
    })),
  }));
export type CiConfig = z.output<typeof CiConfigSchema>;
export type CiJobConfig = CiConfig['jobs'][number];

/** Whether a configuration runs for `trigger` on `branch` (for pull_request: the target branch). */
export function ciTriggerMatches(config: CiConfig, trigger: CiTrigger, branch: string): boolean {
  const t = config.on[trigger];
  return t !== undefined && t.branches.some((p) => matchesBranchPattern(p, branch));
}

/**
 * The configuration offered when a repository has none (§14): installs,
 * lints when there is a lint script, builds and tests a Node.js site. Its
 * comment and step names are in the language of the person who adds it.
 */
export function ciSuggestedConfig(locale: Locale = 'tr'): string {
  const t = SUGGESTED_CONFIG_TEXTS[locale];
  return `# ${t.comment}
on:
  push:
    branches: ["**"]
  pull_request:
    branches: [main]

jobs:
  build:
    image: node:22
    timeout: 20
    steps:
      - name: ${t.install}
        run: npm ci
      - name: Lint
        run: npm run lint --if-present
      - name: ${t.build}
        run: npm run build --if-present
      - name: Test
        run: npm run test --if-present
`;
}

const SUGGESTED_CONFIG_TEXTS: Record<Locale, { comment: string; install: string; build: string }> = {
  tr: { comment: "Tayyar CI: her push'ta ve main'e açılan PR'larda çalışır.", install: 'Bağımlılıkları kur', build: 'Derle' },
  en: { comment: 'Tayyar CI: runs on every push and on pull requests to main.', install: 'Install dependencies', build: 'Build' },
};

/** The Turkish suggested configuration (the default language). */
export const CI_SUGGESTED_CONFIG = ciSuggestedConfig('tr');

/**
 * Texts of the codes the configuration schemas report (ADR-084 stage 4).
 * The API builds its "line N (path): text" errors from them, so they live
 * here rather than in the web dictionaries; the web falls back to them too.
 */
const CI_CONFIG_TEXTS_TR = {
  ci_job_name_invalid: 'İş adı harf, rakam, "_" veya "-" olmalı (en çok 64).',
  ci_image_tag_required: 'İmaj etiketi gerekli (ör. node:22).',
  ci_image_invalid: 'Geçersiz imaj adı.',
  ci_env_name_invalid: 'Değişken adı harf, rakam ve "_" olmalı (en çok 64).',
  ci_env_name_reserved: 'Bu ad platforma ayrılmış (TAYYAR_*, CI, HOME, PATH).',
  ci_env_too_many: `En çok ${CI_ENV_MAX} değişken.`,
  ci_env_value_too_long: `Değişken değeri en çok ${CI_ENV_VALUE_MAX} bayt.`,
  ci_script_empty: 'Komut boş olamaz.',
  ci_script_too_long: `Komut en çok ${CI_SCRIPT_MAX_BYTES / 1024} KB.`,
  ci_timeout_too_long: `En çok ${CI_TIMEOUT_MAX} dakika.`,
  ci_steps_required: 'En az bir adım gerekli.',
  ci_steps_too_many: `En çok ${CI_STEPS_MAX} adım.`,
  ci_trigger_required: 'En az bir tetikleyici gerekli (push veya pull_request).',
  ci_jobs_required: 'En az bir iş gerekli.',
  ci_jobs_too_many: `En çok ${CI_JOBS_MAX} iş.`,
  ci_pages_one_job: 'Yalnızca bir iş "pages" çıktısı verebilir.',
  pages_folder_invalid: 'Geçersiz klasör: repo içinde göreli bir yol olmalı (ör. / , docs, dist).',
  branch_pattern_invalid: 'Geçersiz desen.',
} as const;
export type CiConfigProblem = keyof typeof CI_CONFIG_TEXTS_TR;
export const CI_CONFIG_PROBLEMS = Object.keys(CI_CONFIG_TEXTS_TR) as CiConfigProblem[];

const CI_CONFIG_TEXTS: Record<Locale, Record<CiConfigProblem, string>> = {
  tr: CI_CONFIG_TEXTS_TR,
  en: {
    ci_job_name_invalid: 'A job name may contain letters, digits, "_" and "-" (at most 64).',
    ci_image_tag_required: 'The image needs a tag (e.g. node:22).',
    ci_image_invalid: 'Invalid image name.',
    ci_env_name_invalid: 'A variable name may contain letters, digits and "_" (at most 64).',
    ci_env_name_reserved: 'This name is reserved by the platform (TAYYAR_*, CI, HOME, PATH).',
    ci_env_too_many: `At most ${CI_ENV_MAX} variables.`,
    ci_env_value_too_long: `A variable value is at most ${CI_ENV_VALUE_MAX} bytes.`,
    ci_script_empty: 'The command cannot be empty.',
    ci_script_too_long: `A command is at most ${CI_SCRIPT_MAX_BYTES / 1024} KB.`,
    ci_timeout_too_long: `At most ${CI_TIMEOUT_MAX} minutes.`,
    ci_steps_required: 'At least one step is required.',
    ci_steps_too_many: `At most ${CI_STEPS_MAX} steps.`,
    ci_trigger_required: 'At least one trigger is required (push or pull_request).',
    ci_jobs_required: 'At least one job is required.',
    ci_jobs_too_many: `At most ${CI_JOBS_MAX} jobs.`,
    ci_pages_one_job: 'Only one job can publish "pages".',
    pages_folder_invalid: 'Invalid folder: it must be a relative path inside the repository (e.g. / , docs, dist).',
    branch_pattern_invalid: 'Invalid pattern.',
  },
};

/** Whether a schema message is one of the configuration codes above. */
export const isCiConfigProblem = (message: string): message is CiConfigProblem => Object.hasOwn(CI_CONFIG_TEXTS_TR, message);

/** The text of a configuration code; any other message (zod's own) is returned as it is. */
export function ciConfigProblemText(message: string, locale: Locale = 'tr'): string {
  return isCiConfigProblem(message) ? CI_CONFIG_TEXTS[locale][message] : message;
}

// --- runner ↔ internal API (ADR-060 §4) -------------------------------------------

export const CI_LEASE_SECONDS = 60;
export const CI_HEARTBEAT_SECONDS = 10;
/** Largest log chunk a runner sends; it sends whole lines. */
export const CI_LOG_CHUNK_MAX_BYTES = 64 * 1024;
/** Header that carries the job's lease token next to the runner token. */
export const CI_LEASE_HEADER = 'x-tayyar-lease';

export const CiRunnerNameSchema = z.string().regex(/^[A-Za-z0-9._-]{1,64}$/);

export const CiClaimRequestSchema = z.strictObject({
  runner: z.strictObject({
    name: CiRunnerNameSchema,
    version: z.string().min(1).max(64),
    maxJobs: z.number().int().min(1).max(64),
  }),
});
export type CiClaimRequest = z.infer<typeof CiClaimRequestSchema>;

export const CiLeaseSchema = z.object({
  id: z.uuid(),
  leaseToken: z.string().min(32),
  name: z.string(),
  image: z.string(),
  timeoutMinutes: z.number().int(),
  /** configuration env, secrets and TAYYAR_* (§5); never logged by the runner */
  env: z.record(z.string(), z.string()),
  steps: z.array(z.object({ index: z.number().int(), name: z.string(), script: z.string() })),
  run: z.object({ number: z.number().int(), repository: z.string(), sha: z.string(), branch: z.string() }),
  /**
   * Pages (ADR-066 §6): after a successful job, send this workspace folder
   * to the internal API as a tar. Null when nothing is to be published.
   */
  pagesPath: z.string().nullable().default(null),
  /** language of the runner's own log lines and errors (ADR-084): who triggered the run, else the installation default */
  locale: LocaleSchema.default('tr'),
});
export type CiLease = z.infer<typeof CiLeaseSchema>;

export const CiClaimResponseSchema = z.object({ job: CiLeaseSchema.nullable() });
export type CiClaimResponse = z.infer<typeof CiClaimResponseSchema>;

export const CiHeartbeatResponseSchema = z.object({ cancel: z.boolean() });
export type CiHeartbeatResponse = z.infer<typeof CiHeartbeatResponseSchema>;

export const CiLogRequestSchema = z.strictObject({
  seq: z.number().int().min(0).max(1_000_000),
  /** null: platform lines before the first step (image, source) */
  step: z.number().int().min(0).max(CI_STEPS_MAX - 1).nullable(),
  content: z.string().refine((v) => byteLength(v) <= CI_LOG_CHUNK_MAX_BYTES, 'chunk too large'),
});
export type CiLogRequest = z.infer<typeof CiLogRequestSchema>;

export const CiStepUpdateSchema = z.strictObject({
  state: z.enum(['RUNNING', 'SUCCESS', 'FAILURE', 'SKIPPED']),
  exitCode: z.number().int().nullable().optional(),
});
export type CiStepUpdate = z.infer<typeof CiStepUpdateSchema>;

export const CiFinishRequestSchema = z.strictObject({
  state: z.enum(['SUCCESS', 'FAILURE', 'ERROR', 'CANCELLED']),
  /** short platform message (image pull failed, timeout); never job output */
  error: z.string().max(500).optional(),
});
export type CiFinishRequest = z.infer<typeof CiFinishRequestSchema>;

// --- user API (ADR-060 §9-14) ---------------------------------------------------

export const CiStateSchema = z.enum(['queued', 'running', 'success', 'failure', 'error', 'cancelled', 'skipped']);
export type CiStateName = z.infer<typeof CiStateSchema>;
export const CiEventSchema = z.enum(['push', 'pull_request', 'rerun']);

export const CI_RUN_PAGE_SIZE = 25;

export const CiRunListQuerySchema = z.strictObject({
  branch: z.string().min(1).max(255).optional(),
  state: CiStateSchema.exclude(['skipped']).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});
export type CiRunListQuery = z.infer<typeof CiRunListQuerySchema>;

export const CiRunSummarySchema = z.object({
  number: z.number().int(),
  sha: z.string(),
  branch: z.string(),
  /** commit subject when the run was created */
  title: z.string(),
  event: CiEventSchema,
  /** pull request number, for pull_request runs and their re-runs */
  pullRequest: z.number().int().nullable(),
  state: CiStateSchema,
  triggeredBy: UserRefSchema,
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
});
export type CiRunSummary = z.infer<typeof CiRunSummarySchema>;

export const CiRunListSchema = z.object({
  items: z.array(CiRunSummarySchema),
  page: z.number().int(),
  pageSize: z.number().int(),
  total: z.number().int(),
  /** whether the default branch has .tayyar/ci.yml (else the UI offers CI_SUGGESTED_CONFIG) */
  hasConfig: z.boolean(),
  canRun: z.boolean(),
});
export type CiRunList = z.infer<typeof CiRunListSchema>;

export const CiStepSchema = z.object({
  index: z.number().int(),
  name: z.string(),
  script: z.string(),
  state: CiStateSchema,
  exitCode: z.number().int().nullable(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
});
export type CiStep = z.infer<typeof CiStepSchema>;

export const CiJobSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  image: z.string(),
  state: CiStateSchema,
  timeoutMinutes: z.number().int(),
  /** platform message (runner lost, image pull failed); never job output */
  error: z.string().nullable(),
  cancelRequested: z.boolean(),
  logTruncated: z.boolean(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  steps: z.array(CiStepSchema),
  /** ADR-066 §10: the Pages build made from this job's output, if any */
  pages: z.object({ state: z.enum(['queued', 'running', 'ready', 'failed', 'expired']), error: z.string().nullable() }).nullable().optional(),
});
export type CiJob = z.infer<typeof CiJobSchema>;

export const CiRunSchema = CiRunSummarySchema.extend({
  /** the configuration error, with its line (§2) */
  configError: z.string().nullable(),
  /** the run this one re-ran */
  rerunOf: z.number().int().nullable(),
  jobs: z.array(CiJobSchema),
  canRun: z.boolean(),
});
export type CiRun = z.infer<typeof CiRunSchema>;

/** Largest log page the API returns; the client asks again with `after`. */
export const CI_LOG_PAGE_MAX_BYTES = 512 * 1024;

export const CiLogQuerySchema = z.strictObject({
  /** chunks after this sequence number; -1 for the start */
  after: z.coerce.number().int().min(-1).max(1_000_000).default(-1),
});

export const CiLogSchema = z.object({
  chunks: z.array(z.object({ seq: z.number().int(), step: z.number().int().nullable(), content: z.string() })),
  /** the job has finished: after these chunks nothing more will come */
  done: z.boolean(),
  /** the chunks stop before the end; ask again with after = the last seq */
  more: z.boolean(),
});
export type CiLog = z.infer<typeof CiLogSchema>;

export const CommitStatusStateSchema = z.enum(['pending', 'success', 'failure', 'error']);
export type CommitStatusStateName = z.infer<typeof CommitStatusStateSchema>;

export const CommitStatusSchema = z.object({
  context: z.string(),
  state: CommitStatusStateSchema,
  description: z.string(),
  /** relative (`/ns/repo/ci/runs/3`) or absolute */
  targetUrl: z.string().nullable(),
  createdAt: z.string(),
});
export type CommitStatus = z.infer<typeof CommitStatusSchema>;

export const CommitStatusesSchema = z.object({
  sha: z.string(),
  /** combined state (§9); null when the commit has no status */
  state: CommitStatusStateSchema.nullable(),
  /** the latest status per context, by context name */
  statuses: z.array(CommitStatusSchema),
});
export type CommitStatuses = z.infer<typeof CommitStatusesSchema>;

export const COMMIT_STATUS_BATCH_MAX = 100;

/** `?shas=a,b,c`: the combined state of up to 100 commits at once (commit lists). */
export const CommitStatusBatchQuerySchema = z.strictObject({
  shas: z
    .string()
    .transform((v) => [...new Set(v.split(',').filter(Boolean))])
    .pipe(z.array(z.string().regex(/^([0-9a-f]{40}|[0-9a-f]{64})$/)).min(1).max(COMMIT_STATUS_BATCH_MAX)),
});
export const CommitStatusBatchSchema = z.object({
  /** only commits that have a status */
  items: z.array(z.object({ sha: z.string(), state: CommitStatusStateSchema })),
});
export type CommitStatusBatch = z.infer<typeof CommitStatusBatchSchema>;

/** Combined state of a commit from the latest status per context (§9): failure > pending > success. */
export function combineStatuses(states: readonly CommitStatusStateName[]): CommitStatusStateName | null {
  if (states.length === 0) return null;
  if (states.some((s) => s === 'failure' || s === 'error')) return 'failure';
  if (states.includes('pending')) return 'pending';
  return 'success';
}

export const CI_SECRETS_MAX = 50;
export const CI_SECRET_MAX_BYTES = 32 * 1024;

export const CiSecretNameSchema = z
  .string()
  .regex(/^[A-Z_][A-Z0-9_]{0,63}$/, 'ci_secret_name_invalid')
  .refine((v) => !CI_RESERVED_ENV.test(v), 'ci_secret_name_reserved');

export const PutCiSecretRequestSchema = z.strictObject({
  value: z
    .string()
    .min(1, 'ci_secret_value_required')
    .refine((v) => byteLength(v) <= CI_SECRET_MAX_BYTES, 'ci_secret_value_too_long'),
});
export type PutCiSecretRequest = z.infer<typeof PutCiSecretRequestSchema>;

/** A secret as the API shows it: never the value (§8). */
export const CiSecretSchema = z.object({
  name: z.string(),
  updatedBy: UserRefSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type CiSecret = z.infer<typeof CiSecretSchema>;
export const CiSecretListSchema = z.object({ items: z.array(CiSecretSchema), max: z.number().int() });
export type CiSecretList = z.infer<typeof CiSecretListSchema>;

export const CiAllowedImageSchema = z.object({
  id: z.uuid(),
  pattern: z.string(),
  note: z.string(),
  /** null for the defaults the installation started with */
  createdBy: UserRefSchema.nullable(),
  createdAt: z.string(),
});
export type CiAllowedImage = z.infer<typeof CiAllowedImageSchema>;

export const CreateCiImageRequestSchema = z.strictObject({
  pattern: CiImagePatternSchema,
  note: z.string().trim().max(200).default(''),
});
export type CreateCiImageRequest = z.infer<typeof CreateCiImageRequestSchema>;

export const CiAdminStatusSchema = z.object({
  /** CI_RUNNER_TOKEN is set: without it no runner can connect */
  runnerTokenConfigured: z.boolean(),
  runners: z.array(
    z.object({
      name: z.string(),
      version: z.string(),
      maxJobs: z.number().int(),
      lastSeenAt: z.string(),
      /** seen within the lease time */
      online: z.boolean(),
    }),
  ),
  queued: z.number().int(),
  running: z.number().int(),
  images: z.array(CiAllowedImageSchema),
});
export type CiAdminStatus = z.infer<typeof CiAdminStatusSchema>;

/** The API's answer to a CI job's Pages upload (ADR-066 §6). skipped: the site no longer wants it. */
export const CiPagesResultSchema = z.object({
  state: z.enum(['ready', 'failed', 'skipped']),
  error: z.string().nullable(),
});
export type CiPagesResult = z.infer<typeof CiPagesResultSchema>;
