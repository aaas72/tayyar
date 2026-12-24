import { readFileSync } from 'node:fs';
import { z } from 'zod';

/**
 * Variables that hold secrets. Each may instead be supplied as `<NAME>_FILE`
 * (path to a file containing the value, e.g. a Docker secret). Setting both
 * is an error, so it is never ambiguous which one is in effect.
 */
export const SECRET_ENV_VARS = ['DATABASE_URL', 'MFA_ENCRYPTION_KEY', 'MFA_PREVIOUS_ENCRYPTION_KEY', 'GIT_SSH_INTERNAL_TOKEN', 'SMTP_PASSWORD', 'CI_RUNNER_TOKEN'] as const;

/** Secrets that may only come from a file (ADR-048 §1): never a value in .env. */
const FILE_ONLY_SECRETS = ['SMTP_PASSWORD'] as const;
/** Secrets whose file may be empty, meaning "not set". */
const OPTIONAL_SECRET_FILES = ['SMTP_PASSWORD', 'MFA_PREVIOUS_ENCRYPTION_KEY'] as const;

/** `http(s)://host[:port]` without path, query or trailing slash. */
const Origin = z
  .string()
  .regex(/^https?:\/\/[a-z0-9.-]+(:\d{1,5})?$/i, 'origin');

/** Express `trust proxy` values: named ranges or IP/CIDR literals. */
const TrustedProxy = z
  .string()
  .regex(/^(loopback|linklocal|uniquelocal|[0-9a-f:.]+(\/\d{1,3})?)$/i, 'proxy');

const MIB = 1024 * 1024;

const AbsolutePath = z.string().regex(/^\/(?!.*(?:^|\/)\.\.(?:\/|$))/, 'absolute');

const commaList = (item: z.ZodString) =>
  z
    .string()
    .transform((v) => v.split(',').map((s) => s.trim()).filter(Boolean))
    .pipe(z.array(item).min(1));

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  /** Runtime connection (least-privileged `tayyar_app` role, ADR-028). */
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  API_HOST: z.string().min(1).default('127.0.0.1'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  /**
   * Internal listener (ADR-027): hooks and git-ssh only. In containers this
   * is the API's alias on the gitint network, never 0.0.0.0.
   */
  API_INTERNAL_HOST: z.string().min(1).default('127.0.0.1'),
  API_INTERNAL_PORT: z.coerce.number().int().min(1).max(65535).default(3101),
  /**
   * Browser origins allowed to make state-changing requests (CSRF Origin
   * check). The first one is the public URL used in activation/reset links.
   */
  APP_ORIGINS: commaList(Origin).default(['http://127.0.0.1:3000', 'http://localhost:3000']),
  /** Proxies whose X-Forwarded-For is trusted (SECURITY_ARCHITECTURE §7). */
  TRUSTED_PROXIES: commaList(TrustedProxy).default(['loopback']),
  /** 32-byte AES-256-GCM key for TOTP secrets, base64 (openssl rand -base64 32). */
  MFA_ENCRYPTION_KEY: z
    .base64()
    .transform((v) => Buffer.from(v, 'base64'))
    .refine((b) => b.length === 32, 'length'),
  /** Identifier stored next to each encrypted secret, for key rotation. */
  MFA_ENCRYPTION_KEY_ID: z.string().regex(/^[a-z0-9-]{1,16}$/).default('k1'),
  /**
   * Key rotation (SECURITY §10, Phase 10): the key being replaced and its id.
   * Secrets under it are still read and re-encrypted with the current key on
   * use or by `mfa-rekey`; remove both once that reports nothing left.
   */
  MFA_PREVIOUS_ENCRYPTION_KEY: z
    .base64()
    .transform((v) => Buffer.from(v, 'base64'))
    .refine((b) => b.length === 32, 'length')
    .optional(),
  MFA_PREVIOUS_ENCRYPTION_KEY_ID: z.string().regex(/^[a-z0-9-]{1,16}$/).optional(),
  /** Root of the Git storage volume (GIT_ENGINE_DESIGN §3), owned by the API user. */
  GIT_STORAGE_ROOT: AbsolutePath,
  /** Absolute path, so PATH cannot pick another binary (GIT_ENGINE §4.2 rule 1). */
  GIT_BINARY: AbsolutePath.default('/usr/bin/git'),
  /** Read limits (GIT_ENGINE §10, ADR-039 §8; Q3 is still open). */
  GIT_READ_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(600_000).default(30_000),
  GIT_READ_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(8),
  /** Largest file shown in the web viewer; bigger files get a raw link. */
  GIT_VIEW_MAX_BYTES: z.coerce.number().int().min(1_024).max(64 * MIB).default(MIB),
  /** Largest file served from /raw (buffered until streaming arrives in Phase 5). */
  GIT_RAW_MAX_BYTES: z.coerce.number().int().min(1_024).max(1_024 * MIB).default(20 * MIB),
  /** Committer of commits the platform writes (README initialisation, later merges). */
  GIT_COMMITTER_NAME: z.string().trim().min(1).max(100).regex(/^[^<>\n\0]+$/, 'ident').default('Tayyar'),
  GIT_COMMITTER_EMAIL: z.email().default('noreply@tayyar.invalid'),
  /** Git transport (GIT_ENGINE §10, ADR-040 §14). */
  GIT_TRANSPORT_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(8),
  /** A clone, fetch or push with no data in either direction for this long is killed. */
  GIT_TRANSPORT_IDLE_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(3_600_000).default(600_000),
  /** receive.maxInputSize: largest pack a push may send. */
  GIT_PUSH_MAX_BYTES: z.coerce.number().int().min(1_024).max(64 * 1_024 * MIB).default(2 * 1_024 * MIB),
  /** Pushes are refused while the storage volume has less free space (ADR-040 §10). */
  GIT_MIN_FREE_BYTES: z.coerce.number().int().min(0).default(1_024 * MIB),
  /** Archive downloads (ADR-044 §8): time and size of one archive, archives built at once. */
  GIT_ARCHIVE_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(3_600_000).default(120_000),
  GIT_ARCHIVE_MAX_BYTES: z.coerce.number().int().min(1_024).max(64 * 1_024 * MIB).default(512 * MIB),
  GIT_ARCHIVE_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(2),
  /** Base of SSH clone URLs, e.g. ssh://git@git.example.com:2222; unset = no SSH URL shown. */
  GIT_SSH_URL: z
    .string()
    .regex(/^ssh:\/\/[a-z0-9._-]+@[a-z0-9.-]+(:\d{1,5})?$/i, 'ssh_url')
    .optional(),
  /** Shared secret of git-ssh and the internal API (ADR-040 §2); unset = SSH endpoints refuse. */
  GIT_SSH_INTERNAL_TOKEN: z.string().min(32).max(512).optional(),
  /** Shared secret of the CI runner and the internal API (ADR-060 §4); unset = runners are refused, CI runs stay queued. */
  CI_RUNNER_TOKEN: z.string().min(32).max(512).optional(),
  /**
   * Append-only file that receives the newest audit chain hash after every
   * sealing (ADR-049 §5); in production on a write-once target. Unset = no
   * anchors (the admin panel says so).
   */
  AUDIT_ANCHOR_FILE: AbsolutePath.optional(),
  /**
   * E-mail (ADR-048 §1). No SMTP_HOST = e-mail is off: no "forgot password",
   * notifications stay in the app. The password comes only from
   * SMTP_PASSWORD_FILE.
   */
  SMTP_HOST: z.string().regex(/^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/i, 'host').optional(),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).optional(),
  /** tls: TLS from the start (465); starttls: upgrade required (587); none: only to localhost or in development. */
  SMTP_SECURITY: z.enum(['tls', 'starttls', 'none']).default('starttls'),
  SMTP_USER: z.string().min(1).max(256).regex(/^[^\r\n\0]+$/, 'ident').optional(),
  SMTP_PASSWORD: z.string().min(1).max(1024).optional(),
  MAIL_FROM: z.email().optional(),
  /** Root of links in e-mails; defaults to the first APP_ORIGINS entry. */
  APP_PUBLIC_URL: Origin.optional(),
  /**
   * Two-step verification (TOTP) as a whole (ADR-061). Off by the product
   * owner's decision: everyone signs in with the password alone, the MFA
   * routes answer 404 and stored factors are kept but not asked. true brings
   * back SECURITY §5.2 with MFA_ENFORCE below.
   */
  MFA_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  /**
   * MFA for ADMIN and AUDITOR when MFA_ENABLED (SECURITY §5.2). false only outside production,
   * for local development (ADR-052); users may still turn MFA on themselves.
   */
  MFA_ENFORCE: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  /**
   * Alert when no backup succeeded for this many hours (ADR-056 §7; a daily
   * backup plus slack). 0 = no backup alert (development has no backups).
   */
  ALERT_BACKUP_MAX_AGE_HOURS: z.coerce.number().int().min(0).max(24 * 30).default(26),
  /**
   * Pages (ADR-066 §2): sites are served at <label>.PAGES_DOMAIN, previews at
   * <label>--pr-<n>.PAGES_DOMAIN. Unset = Pages is off. Must not be an
   * APP_ORIGINS host: sites never share the app's origin.
   */
  PAGES_DOMAIN: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/, 'domain')
    .optional(),
  /** Scheme and port of site links (development: http and the stack's 8080). */
  PAGES_SCHEME: z.enum(['https', 'http']).default('https'),
  PAGES_PORT: z.string().regex(/^\d{1,5}$/, 'port').optional(),
  PAGES_MAX_SITE_BYTES: z.coerce.number().int().min(1_024 * 1_024).max(2_048 * MIB).default(200 * MIB),
  PAGES_MAX_FILES: z.coerce.number().int().min(10).max(200_000).default(20_000),
  /**
   * Browser commits (ADR-067 §8): bytes per file, bytes per commit (decoded),
   * files per commit. Nginx lets 40 MB request bodies through on the commit
   * route; base64 makes 25 MB about 34 MB, so raise both together.
   */
  WEB_COMMIT_MAX_FILE_BYTES: z.coerce.number().int().min(1_024).max(100 * MIB).default(10 * MIB),
  WEB_COMMIT_MAX_BYTES: z.coerce.number().int().min(1_024).max(200 * MIB).default(25 * MIB),
  WEB_COMMIT_MAX_FILES: z.coerce.number().int().min(1).max(1_000).default(100),
  /**
   * Code search (ADR-068 §12). false: the search box is hidden, the routes
   * answer 404 and nothing is indexed. Limits per file and per repository;
   * a search runs under CODE_SEARCH_TIMEOUT_MS.
   */
  CODE_SEARCH_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  CODE_SEARCH_MAX_FILE_BYTES: z.coerce.number().int().min(1_024).max(10 * MIB).default(512 * 1_024),
  CODE_SEARCH_MAX_REPO_BYTES: z.coerce.number().int().min(MIB).max(4_096 * MIB).default(256 * MIB),
  CODE_SEARCH_MAX_REPO_FILES: z.coerce.number().int().min(10).max(1_000_000).default(100_000),
  CODE_SEARCH_TIMEOUT_MS: z.coerce.number().int().min(500).max(30_000).default(5_000),
  /**
   * Dependency alerts (ADR-074 §2–4). DEPENDENCY_SCAN_ENABLED=false: pushes
   * queue nothing and nothing is scanned. ADVISORY_SYNC_ENABLED=true: the
   * OSV archives are downloaded daily from ADVISORY_SOURCE_URL (GET only,
   * nothing about repositories is sent); otherwise an ADMIN uploads them.
   */
  DEPENDENCY_SCAN_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  ADVISORY_SYNC_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  ADVISORY_SOURCE_URL: z
    .string()
    .url()
    .refine((v) => /^https?:\/\//.test(v), 'http(s) only')
    .transform((v) => v.replace(/\/+$/, ''))
    .default('https://osv-vulnerabilities.storage.googleapis.com'),
  /** Language of e-mails and server messages for people who have not chosen one (ADR-084); English when unset (ADR-085). */
  TAYYAR_DEFAULT_LOCALE: z.enum(['tr', 'en']).default('en'),
  /** Hour of the day (UTC) the nightly repository maintenance starts (ADR-081); 0 = 03:00 in Istanbul. */
  REPO_MAINTENANCE_HOUR_UTC: z.coerce.number().int().min(0).max(23).default(0),
  /** Periodic cleanup jobs (ADR-030). */
  SCHEDULER_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
});

export type AppConfig = Readonly<z.infer<typeof EnvSchema>>;

/** Thrown when the environment is invalid. The message never contains values. */
export class EnvValidationError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(
      `Invalid environment configuration:\n${problems.map((p) => `  - ${p}`).join('\n')}`,
    );
    this.name = 'EnvValidationError';
  }
}

type Env = Record<string, string | undefined>;

function resolveSecretFiles(env: Env, problems: string[]): Env {
  const resolved: Env = { ...env };
  for (const name of SECRET_ENV_VARS) {
    const fileVar = `${name}_FILE`;
    const filePath = env[fileVar];
    if (!filePath) continue;
    if (env[name]) {
      problems.push(`${name}: set either ${name} or ${fileVar}, not both`);
      continue;
    }
    let value: string;
    try {
      value = readFileSync(filePath, 'utf8').trim();
    } catch {
      problems.push(`${fileVar}: file cannot be read`);
      continue;
    }
    if (value !== '') resolved[name] = value;
    // An empty SMTP password file means "no SMTP login" (Phase 10: the
    // production compose always mounts the file); any other secret is required.
    else if (!(OPTIONAL_SECRET_FILES as readonly string[]).includes(name)) problems.push(`${fileVar}: file is empty`);
  }
  return resolved;
}

/** Human-readable issue text built only from the issue code, never the input. */
function describe(issue: z.core.$ZodIssue): string {
  switch (issue.code) {
    case 'invalid_type':
      return issue.input === undefined ? 'is required' : `must be a ${issue.expected}`;
    case 'invalid_format':
      if (issue.format === 'url') return 'must be a postgresql:// URL';
      if (issue.format === 'regex' && issue.message === 'origin') return 'must be origins like https://git.example.com (comma separated)';
      if (issue.format === 'regex' && issue.message === 'proxy') return 'must be loopback, linklocal, uniquelocal or IP/CIDR values (comma separated)';
      if (issue.format === 'base64') return 'must be base64';
      if (issue.format === 'regex' && issue.message === 'absolute') return 'must be an absolute path without ".."';
      if (issue.format === 'regex' && issue.message === 'ident') return 'must not contain <, > or line breaks';
      if (issue.format === 'email') return 'must be an e-mail address';
      if (issue.format === 'regex' && issue.message === 'ssh_url') return 'must look like ssh://git@host:2222';
      if (issue.format === 'regex' && issue.message === 'host') return 'must be a host name or IPv4 address';
      if (issue.format === 'regex' && issue.message === 'domain') return 'must be a domain with at least two labels, like pages.git.example.com';
      if (issue.format === 'regex' && issue.message === 'port') return 'must be a port number';
      return `has an invalid ${issue.format} format`;
    case 'custom':
      return issue.message === 'length' ? 'must decode to exactly 32 bytes' : 'is invalid';
    case 'invalid_value':
      return `must be one of: ${issue.values.join(', ')}`;
    case 'too_small':
    case 'too_big':
      return 'is out of range';
    default:
      return 'is invalid';
  }
}

/**
 * Validates the environment and returns a frozen config. Throws
 * {@link EnvValidationError} listing every problem at once; values are never
 * echoed, so the message is safe to log.
 */
export function loadConfig(env: Env = process.env): AppConfig {
  const problems: string[] = [];
  // `FOO=` in a .env file means "not set", not "set to an empty string".
  const nonEmpty = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== ''));
  for (const name of FILE_ONLY_SECRETS) {
    if (nonEmpty[name]) problems.push(`${name}: not allowed, use ${name}_FILE`);
  }
  const resolved = resolveSecretFiles(
    Object.fromEntries(Object.entries(nonEmpty).filter(([k]) => !(FILE_ONLY_SECRETS as readonly string[]).includes(k))),
    problems,
  );
  const result = EnvSchema.safeParse(resolved);
  if (!result.success) {
    for (const issue of result.error.issues) {
      problems.push(`${String(issue.path[0] ?? '')}: ${describe(issue)}`);
    }
  }
  if (result.success) problems.push(...mailProblems(result.data));
  if (result.success && Boolean(result.data.MFA_PREVIOUS_ENCRYPTION_KEY) !== Boolean(result.data.MFA_PREVIOUS_ENCRYPTION_KEY_ID)) {
    problems.push('MFA_PREVIOUS_ENCRYPTION_KEY: MFA_PREVIOUS_ENCRYPTION_KEY and MFA_PREVIOUS_ENCRYPTION_KEY_ID go together');
  }
  if (result.success && result.data.MFA_PREVIOUS_ENCRYPTION_KEY_ID === result.data.MFA_ENCRYPTION_KEY_ID) {
    problems.push('MFA_PREVIOUS_ENCRYPTION_KEY_ID: must differ from MFA_ENCRYPTION_KEY_ID');
  }
  if (result.success && !result.data.MFA_ENFORCE && result.data.NODE_ENV === 'production') {
    problems.push('MFA_ENFORCE: cannot be false in production (ADR-052)');
  }
  if (result.success) problems.push(...pagesProblems(result.data));
  if (problems.length > 0 || !result.success) {
    throw new EnvValidationError(problems);
  }
  return Object.freeze(result.data);
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

/** Rules across the mail settings (ADR-048 §1). Messages never contain values. */
function mailProblems(c: z.infer<typeof EnvSchema>): string[] {
  const problems: string[] = [];
  const mailOnly = ['SMTP_PORT', 'SMTP_USER', 'SMTP_PASSWORD', 'MAIL_FROM'] as const;
  if (!c.SMTP_HOST) {
    for (const name of mailOnly) if (c[name] !== undefined) problems.push(`${name}: set SMTP_HOST too, or remove it`);
    return problems;
  }
  if (!c.MAIL_FROM) problems.push('MAIL_FROM: is required when SMTP_HOST is set');
  if (Boolean(c.SMTP_USER) !== Boolean(c.SMTP_PASSWORD)) problems.push('SMTP_USER: SMTP_USER and SMTP_PASSWORD_FILE go together');
  if (c.SMTP_SECURITY === 'none' && c.NODE_ENV === 'production' && !LOCAL_HOSTS.has(c.SMTP_HOST.toLowerCase())) {
    problems.push('SMTP_SECURITY: none is only allowed to localhost or outside production');
  }
  if (c.SMTP_SECURITY === 'none' && c.SMTP_PASSWORD && !LOCAL_HOSTS.has(c.SMTP_HOST.toLowerCase())) {
    problems.push('SMTP_SECURITY: a password is never sent without TLS');
  }
  return problems;
}

/**
 * Pages runs user JavaScript, so its hosts must never be an app origin or
 * contain one (ADR-066 §2). Messages never contain values.
 */
function pagesProblems(c: z.infer<typeof EnvSchema>): string[] {
  const domain = c.PAGES_DOMAIN;
  if (!domain) return [];
  const problems: string[] = [];
  for (const origin of c.APP_ORIGINS) {
    const host = new URL(origin).hostname.toLowerCase();
    if (host === domain || host.endsWith(`.${domain}`)) {
      problems.push('PAGES_DOMAIN: an APP_ORIGINS host lies under it; sites must not share the app origin');
      break;
    }
  }
  // the local full stack runs the production images over http (*.localhost resolves to this machine)
  const local = domain === 'localhost' || domain.endsWith('.localhost');
  if (c.NODE_ENV === 'production' && c.PAGES_SCHEME !== 'https' && !local) problems.push('PAGES_SCHEME: must be https in production (http only under .localhost)');
  return problems;
}
