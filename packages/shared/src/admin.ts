import { z } from 'zod';
import { LOCALE_TAGS, type Locale } from './locale.js';
import { SystemRoleSchema } from './auth.js';
import { DisplayNameSchema, EmailSchema, UsernameSchema } from './identity.js';
import { PasswordInputSchema } from './password.js';

export const ADMIN_PATHS = {
  users: '/api/v1/admin/users',
  auditLogs: '/api/v1/admin/audit-logs',
  reconcile: '/api/v1/admin/reconcile',
  maintenanceRuns: '/api/v1/admin/maintenance-runs',
  system: '/api/v1/admin/system',
  testEmail: '/api/v1/admin/system/test-email',
  projects: '/api/v1/admin/projects',
  alerts: '/api/v1/admin/alerts',
  ci: '/api/v1/admin/ci',
} as const;

export const UserStatusSchema = z.enum(['ACTIVE', 'SUSPENDED', 'DEACTIVATED']);

/** POST /admin/users. Open registration is off (ADR-036): only ADMINs create users. */
/**
 * How an activation or reset link reaches the user (ADR-053): by e-mail
 * (the admin never sees it) or shown once to the admin. Default: e-mail when
 * SMTP is set up, otherwise shown.
 */
export const LinkDeliverySchema = z.enum(['email', 'link']);
export type LinkDelivery = z.infer<typeof LinkDeliverySchema>;

export const CreateUserRequestSchema = z.strictObject({
  username: UsernameSchema,
  email: EmailSchema,
  displayName: DisplayNameSchema,
  systemRole: SystemRoleSchema.default('USER'),
  delivery: LinkDeliverySchema.optional(),
});
export type CreateUserRequest = z.infer<typeof CreateUserRequestSchema>;

export const ChangeRoleRequestSchema = z.strictObject({ systemRole: SystemRoleSchema });
export type ChangeRoleRequest = z.infer<typeof ChangeRoleRequestSchema>;

/** Reason is stored in the audit log; required for MFA resets. */
export const ReasonSchema = z.string().trim().min(3).max(500);
export const SuspendRequestSchema = z.strictObject({ reason: ReasonSchema.optional() });
export const MfaResetRequestSchema = z.strictObject({ reason: ReasonSchema });

/**
 * ADR-077: an ADMIN sets another user's password. The same policy as the
 * user's own password applies (checked by the API, codes in `problems`).
 */
export const SetPasswordRequestSchema = z.strictObject({ password: PasswordInputSchema });
export type SetPasswordRequest = z.infer<typeof SetPasswordRequestSchema>;

/**
 * ADR-077: deletes a user. `confirm` is the user name typed by the ADMIN and
 * must match. A user who left no trace is removed; otherwise the account is
 * anonymised (status DEACTIVATED) and their work stays under a placeholder name.
 */
export const DeleteUserRequestSchema = z.strictObject({ confirm: z.string().trim().max(64), reason: ReasonSchema.optional() });
export type DeleteUserRequest = z.infer<typeof DeleteUserRequestSchema>;
export const DeleteUserOutcomeSchema = z.enum(['removed', 'anonymized']);
export const DeleteUserResponseSchema = z.object({ outcome: DeleteUserOutcomeSchema });
export type DeleteUserResponse = z.infer<typeof DeleteUserResponseSchema>;
/**
 * Shown for an anonymised user wherever their old work is listed. Written once,
 * in the language of the administrator who deletes the account (ADR-085).
 */
export const DELETED_USER_DISPLAY_NAMES: Record<Locale, string> = { tr: 'Silinmiş kullanıcı', en: 'Deleted user' };

export const AdminUserSchema = z.object({
  id: z.uuid(),
  username: z.string(),
  email: z.string(),
  displayName: z.string(),
  systemRole: SystemRoleSchema,
  status: UserStatusSchema,
  activated: z.boolean(),
  mfaEnabled: z.boolean(),
  lastLoginAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
});
export type AdminUser = z.infer<typeof AdminUserSchema>;

/**
 * List filter (ADR-055 §3): active = may sign in; invited = activation link
 * not used yet; suspended = suspended. Deleted (DEACTIVATED, ADR-077) users
 * are not listed.
 */
export const UserListFilterSchema = z.enum(['active', 'invited', 'suspended']);
export type UserListFilter = z.infer<typeof UserListFilterSchema>;

export const UserListQuerySchema = z.strictObject({
  q: z.string().trim().max(100).optional(),
  status: UserListFilterSchema.optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});

export const UserListSchema = z.object({
  items: z.array(AdminUserSchema),
  page: z.number(),
  pageSize: z.number(),
  /** matches of the search and the filter */
  total: z.number(),
  /** matches of the search per filter, for the filter chips */
  counts: z.object({ all: z.number(), active: z.number(), invited: z.number(), suspended: z.number() }),
});
export type UserList = z.infer<typeof UserListSchema>;

/**
 * One-time activation / reset link. The token is in the URL fragment, so it
 * never reaches server logs or Referer headers; shown to the ADMIN once.
 */
/** POST /admin/users/:id/password-reset; body optional. */
export const IssueLinkRequestSchema = z.strictObject({ delivery: LinkDeliverySchema.optional() }).optional();
export type IssueLinkRequest = z.infer<typeof IssueLinkRequestSchema>;

/** Exactly one of emailedTo and url is set. */
export const IssuedLinkSchema = z.object({
  purpose: z.enum(['ACTIVATION', 'RESET']),
  expiresAt: z.iso.datetime(),
  /** the link went to this address; the admin does not see it */
  emailedTo: z.string().nullable(),
  /** the link itself, shown once, when it was not e-mailed */
  url: z.url().nullable(),
});
export type IssuedLink = z.infer<typeof IssuedLinkSchema>;

export const CreateUserResponseSchema = z.object({ user: AdminUserSchema, link: IssuedLinkSchema });
export type CreateUserResponse = z.infer<typeof CreateUserResponseSchema>;

/**
 * Audit filters (ADR-049 §6–7), shared by the list and the export.
 * action: an exact action, or a prefix ending in "." (e.g. "auth.").
 * from/to: UTC dates (YYYY-MM-DD), both inclusive.
 */
const AuditFilterFields = {
  action: z.string().trim().max(100).regex(/^[a-z_.]+$/).optional(),
  actorId: z.uuid().optional(),
  actor: z.string().trim().toLowerCase().max(64).regex(/^[a-z0-9._-]+$/).optional(),
  repository: z.string().trim().toLowerCase().max(200).regex(/^[a-z0-9._-]+\/[a-z0-9._-]+$/).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
};

export const AuditLogQuerySchema = z.strictObject({
  /** Cursor: return entries with seq < before. */
  before: z.string().regex(/^\d{1,19}$/).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  ...AuditFilterFields,
});
export type AuditLogQuery = z.infer<typeof AuditLogQuerySchema>;

/** Largest export (ADR-049 §6). */
export const AUDIT_EXPORT_MAX_ROWS = 100_000;
export const AuditExportQuerySchema = z.strictObject({
  format: z.enum(['csv', 'ndjson']).default('csv'),
  ...AuditFilterFields,
});
export type AuditExportQuery = z.infer<typeof AuditExportQuerySchema>;

export const AuditLogEntrySchema = z.object({
  seq: z.string(),
  occurredAt: z.iso.datetime(),
  actorType: z.string(),
  actorId: z.uuid().nullable(),
  actorUsername: z.string().nullable(),
  action: z.string(),
  targetType: z.string().nullable(),
  targetId: z.uuid().nullable(),
  adminOverride: z.boolean(),
  namespaceId: z.uuid().nullable(),
  repositoryId: z.uuid().nullable(),
  ip: z.string().nullable(),
  userAgent: z.string().nullable(),
  requestId: z.string().nullable(),
  metadata: z.unknown(),
  /** sealed into the hash chain (ADR-049) */
  sealed: z.boolean(),
});
export type AuditLogEntry = z.infer<typeof AuditLogEntrySchema>;

export const AuditLogPageSchema = z.object({
  items: z.array(AuditLogEntrySchema),
  nextBefore: z.string().nullable(),
});
export type AuditLogPage = z.infer<typeof AuditLogPageSchema>;

/** Audit hash chain state for the admin panel (ADR-049 §7). */
export const AuditChainStatusSchema = z.object({
  lastSealedSeq: z.string().nullable(),
  lastSealedAt: z.iso.datetime().nullable(),
  unsealed: z.number().int(),
  anchorFileConfigured: z.boolean(),
  lastVerification: z
    .object({ at: z.iso.datetime(), ok: z.boolean(), summary: z.unknown() })
    .nullable(),
});
export type AuditChainStatus = z.infer<typeof AuditChainStatusSchema>;

export const AuditVerifyResultSchema = z.object({
  ok: z.boolean(),
  checked: z.number().int(),
  lastSeq: z.string().nullable(),
  firstBadSeq: z.string().nullable(),
  reason: z.string().nullable(),
  late: z.number().int(),
  anchors: z.object({
    configured: z.boolean(),
    checked: z.number().int(),
    unreadable: z.boolean(),
    findings: z.array(z.object({ seq: z.string(), problem: z.enum(['missing', 'mismatch']) })),
  }),
});
export type AuditVerifyResult = z.infer<typeof AuditVerifyResultSchema>;


/** Backup, restore, reconcile and audit verification runs (ADR-050). */
/** repo_maintenance: nightly gc; repo_fsck: weekly integrity sample (ADR-081). */
export const MaintenanceKindSchema = z.enum(['backup', 'restore', 'reconcile', 'audit_verify', 'repo_maintenance', 'repo_fsck']);
export type MaintenanceKind = z.infer<typeof MaintenanceKindSchema>;
export const MaintenanceRunSchema = z.object({
  id: z.uuid(),
  kind: MaintenanceKindSchema,
  status: z.enum(['RUNNING', 'SUCCEEDED', 'FAILED']),
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
  triggeredBy: z.string().nullable(),
  summary: z.record(z.string(), z.unknown()),
});
export type MaintenanceRun = z.infer<typeof MaintenanceRunSchema>;
export const MaintenanceRunQuerySchema = z.strictObject({
  kind: MaintenanceKindSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export type MaintenanceRunQuery = z.infer<typeof MaintenanceRunQuerySchema>;
export const MaintenanceRunListSchema = z.object({ items: z.array(MaintenanceRunSchema) });
export type MaintenanceRunList = z.infer<typeof MaintenanceRunListSchema>;
export const ReconcileStartedSchema = z.object({ runId: z.uuid() });
/** POST: start the nightly maintenance or the integrity check now (ADMIN). */
export const REPO_MAINTENANCE_PATHS = { maintenance: '/api/v1/admin/repo-maintenance', fsck: '/api/v1/admin/repo-fsck' } as const;

/** Disk use of the Git storage: warning from 80 %, critical from 90 % (Phase 9 plan §3). */
export const STORAGE_WARNING_PERCENT = 80;
export const STORAGE_CRITICAL_PERCENT = 90;
export const StorageLevelSchema = z.enum(['ok', 'warning', 'critical']);
export type StorageLevel = z.infer<typeof StorageLevelSchema>;
export function storageLevel(usedPercent: number): StorageLevel {
  if (usedPercent >= STORAGE_CRITICAL_PERCENT) return 'critical';
  if (usedPercent >= STORAGE_WARNING_PERCENT) return 'warning';
  return 'ok';
}

/** GET /api/v1/admin/system (ADMIN, AUDITOR). */
export const SystemStatusSchema = z.object({
  version: z.object({ app: z.string(), node: z.string(), git: z.string() }),
  counts: z.object({
    users: z.object({ active: z.number().int(), suspended: z.number().int(), deactivated: z.number().int() }),
    projects: z.number().int(),
    repositories: z.object({ active: z.number().int(), trash: z.number().int() }),
    openPullRequests: z.number().int(),
  }),
  storage: z.object({
    totalBytes: z.number(),
    freeBytes: z.number(),
    usedPercent: z.number(),
    level: StorageLevelSchema,
    writeBlock: z.enum(['write_freeze', 'storage_full']).nullable(),
    /** ADR-066: the Pages builds on this disk (sum of ready builds). Optional for older fixtures; the API always sends it. */
    pagesBytes: z.number().optional(),
  }),
  database: z.object({ sizeBytes: z.number() }),
  maintenance: z.object({
    lastBackup: MaintenanceRunSchema.nullable(),
    lastRestore: MaintenanceRunSchema.nullable(),
    lastReconcile: MaintenanceRunSchema.nullable(),
    lastAuditVerify: MaintenanceRunSchema.nullable(),
    lastSeal: z.object({ seq: z.string(), at: z.iso.datetime().nullable() }).nullable(),
    unsealed: z.number().int(),
  }),
  email: z.object({
    enabled: z.boolean(),
    smtp: z.object({ host: z.string(), port: z.number().int(), security: z.enum(['tls', 'starttls', 'none']) }).nullable(),
    /** messages created in the last 24 hours, by their state now */
    last24h: z.object({ pending: z.number().int(), sent: z.number().int(), failed: z.number().int() }),
    /** all messages still waiting to be sent */
    backlog: z.number().int(),
  }),
});
export type SystemStatus = z.infer<typeof SystemStatusSchema>;

/** GET /api/v1/admin/projects (ADMIN, AUDITOR). */
export const AdminProjectListQuerySchema = UserListQuerySchema;
export type AdminProjectListQuery = z.infer<typeof AdminProjectListQuerySchema>;
export const AdminProjectSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  path: z.string(),
  description: z.string(),
  members: z.number().int(),
  repositories: z.number().int(),
  createdAt: z.iso.datetime(),
});
export type AdminProject = z.infer<typeof AdminProjectSchema>;
export const AdminProjectListSchema = z.object({
  items: z.array(AdminProjectSchema),
  page: z.number(),
  pageSize: z.number(),
  total: z.number(),
});
export type AdminProjectList = z.infer<typeof AdminProjectListSchema>;

/** Built-in alerts (Phase 10, ADR-056 §7). GET /api/v1/admin/alerts (ADMIN, AUDITOR). */
export const AlertKindSchema = z.enum(['storage', 'write_freeze', 'backup', 'audit_chain', 'email_failed', 'reconcile', 'ci_runner', 'repo_integrity']);
export type AlertKind = z.infer<typeof AlertKindSchema>;
export const AlertSeveritySchema = z.enum(['warning', 'critical']);
export type AlertSeverity = z.infer<typeof AlertSeveritySchema>;
/** Numbers and times only: the alert e-mail and the panel build their text from these. */
export const AlertDetailsSchema = z.object({
  usedPercent: z.number().optional(),
  storageFull: z.boolean().optional(),
  frozenSince: z.iso.datetime().optional(),
  lastSuccessAt: z.iso.datetime().nullable().optional(),
  lastFailed: z.boolean().optional(),
  maxAgeHours: z.number().optional(),
  failed: z.number().optional(),
  findings: z.number().optional(),
  runFailed: z.boolean().optional(),
  firstBadSeq: z.string().nullable().optional(),
  /** ci_runner: jobs waiting, and since when the oldest one waits */
  queued: z.number().optional(),
  queuedSince: z.iso.datetime().optional(),
  /** repo_integrity: repositories the last fsck found damaged */
  corrupt: z.number().optional(),
});
export type AlertDetails = z.infer<typeof AlertDetailsSchema>;
export const SystemAlertSchema = z.object({
  id: z.uuid(),
  kind: AlertKindSchema,
  severity: AlertSeveritySchema,
  openedAt: z.iso.datetime(),
  resolvedAt: z.iso.datetime().nullable(),
  details: AlertDetailsSchema,
});
export type SystemAlert = z.infer<typeof SystemAlertSchema>;
/** Open alerts, and those resolved in the last 7 days (newest first, at most 20). */
export const SystemAlertListSchema = z.object({ open: z.array(SystemAlertSchema), recent: z.array(SystemAlertSchema) });
export type SystemAlertList = z.infer<typeof SystemAlertListSchema>;

export const ALERT_TITLES: Record<AlertKind, string> = {
  storage: 'Disk doluluğu',
  write_freeze: 'Yazma dondurma sürüyor',
  backup: 'Yedek',
  audit_chain: 'Audit zinciri',
  email_failed: 'E-posta gönderilemiyor',
  reconcile: 'Uzlaştırma bulguları',
  ci_runner: 'CI çalıştırıcısı yok',
  repo_integrity: 'Repo bütünlüğü',
};

/** English alert titles (ADR-084); ALERT_TITLES is the Turkish set. */
export const ALERT_TITLES_EN: Record<AlertKind, string> = {
  storage: 'Disk usage',
  write_freeze: 'Write freeze in place',
  backup: 'Backup',
  audit_chain: 'Audit chain',
  email_failed: 'E-mail cannot be sent',
  reconcile: 'Reconcile findings',
  ci_runner: 'No CI runner',
  repo_integrity: 'Repository integrity',
};

export const alertTitle = (kind: AlertKind, locale: Locale = 'tr'): string => (locale === 'en' ? ALERT_TITLES_EN : ALERT_TITLES)[kind];

const dateTime = (iso: string, locale: Locale = 'tr') =>
  new Date(iso).toLocaleString(LOCALE_TAGS[locale], { timeZone: 'Europe/Istanbul', dateStyle: 'short', timeStyle: 'short' });
const pct = (n: number) => `%${n.toLocaleString('tr-TR', { maximumFractionDigits: 1 })}`;
const pctEn = (n: number) => `${n.toLocaleString('en-GB', { maximumFractionDigits: 1 })}%`;

/** The English sentence of an alert (ADR-084); alertDescription gives the Turkish one. */
function alertDescriptionEn(kind: AlertKind, severity: AlertSeverity, d: AlertDetails): string {
  switch (kind) {
    case 'storage': {
      const limit = severity === 'critical' ? `critical at ${STORAGE_CRITICAL_PERCENT}%` : `warning at ${STORAGE_WARNING_PERCENT}%`;
      const full = d.storageFull ? ' Free space is below the minimum: pushes are refused.' : '';
      return `The Git storage disk is ${pctEn(d.usedPercent ?? 0)} full (${limit}).${full}`;
    }
    case 'write_freeze':
      return `A write freeze has been in place ${d.frozenSince ? `since ${dateTime(d.frozenSince, 'en')}` : 'for a long time'}; Git writes are refused. A backup or restore may have stopped half-way (runbook).`;
    case 'backup':
      if (d.lastFailed) return `The last backup failed.${d.lastSuccessAt ? ` Last successful backup: ${dateTime(d.lastSuccessAt, 'en')}.` : ' There is no successful backup yet.'}`;
      return d.lastSuccessAt ? `The last successful backup is from ${dateTime(d.lastSuccessAt, 'en')}; older than ${d.maxAgeHours ?? 26} hours.` : 'There is no successful backup yet.';
    case 'audit_chain':
      return `The audit chain check found a problem${d.firstBadSeq ? ` (first inconsistent record #${d.firstBadSeq})` : ''}. See Administration → Audit log.`;
    case 'email_failed':
      return `${d.failed ?? 0} e-mails could not be sent in the last 24 hours. Check the SMTP settings and server.`;
    case 'reconcile':
      return d.runFailed ? 'The last reconcile run failed.' : `The last reconcile reported ${d.findings ?? 0} findings. Details: Administration → Maintenance.`;
    case 'repo_integrity':
      return d.runFailed
        ? 'The last repository integrity check did not finish. Details: Administration → Maintenance.'
        : `The last integrity check found damage in ${d.corrupt ?? 0} repositories. Details: Administration → Maintenance; a restore from backup may be needed (runbook).`;
    case 'ci_runner':
      return `${d.queued ?? 0} CI jobs have been waiting ${d.queuedSince ? `since ${dateTime(d.queuedSince, 'en')}` : 'for a while'} and no runner is online. Check the runner service (installation guide §11, Administration → CI).`;
  }
}

/** One Turkish sentence (or two) describing an alert; used by the e-mail and the admin panel. */
export function alertDescription(kind: AlertKind, severity: AlertSeverity, d: AlertDetails, locale: Locale = 'tr'): string {
  if (locale === 'en') return alertDescriptionEn(kind, severity, d);
  switch (kind) {
    case 'storage': {
      const limit = severity === 'critical' ? `kritik eşik %${STORAGE_CRITICAL_PERCENT}` : `uyarı eşiği %${STORAGE_WARNING_PERCENT}`;
      const full = d.storageFull ? " Boş alan alt sınırın altında: push'lar reddediliyor." : '';
      return `Git deposu diski ${pct(d.usedPercent ?? 0)} dolu (${limit}).${full}`;
    }
    case 'write_freeze':
      return `Yazma dondurma ${d.frozenSince ? `${dateTime(d.frozenSince)} saatinden` : 'uzun süredir'} beri açık; Git yazmaları reddediliyor. Yedek ya da geri yükleme yarıda kalmış olabilir (runbook).`;
    case 'backup':
      if (d.lastFailed) return `Son yedek başarısız oldu.${d.lastSuccessAt ? ` Son başarılı yedek: ${dateTime(d.lastSuccessAt)}.` : ' Henüz başarılı yedek yok.'}`;
      return d.lastSuccessAt
        ? `Son başarılı yedek ${dateTime(d.lastSuccessAt)} tarihli; ${d.maxAgeHours ?? 26} saatten eski.`
        : 'Henüz başarılı yedek yok.';
    case 'audit_chain':
      return `Audit zinciri doğrulaması sorun buldu${d.firstBadSeq ? ` (ilk tutarsız kayıt #${d.firstBadSeq})` : ''}. Yönetim → Audit sayfasından ayrıntıya bakın.`;
    case 'email_failed':
      return `Son 24 saatte ${d.failed ?? 0} e-posta gönderilemedi. SMTP ayarlarını ve sunucuyu kontrol edin.`;
    case 'reconcile':
      return d.runFailed ? 'Son uzlaştırma çalışması başarısız oldu.' : `Son uzlaştırma ${d.findings ?? 0} bulgu raporladı. Ayrıntı: Yönetim → Bakım.`;
    case 'repo_integrity':
      return d.runFailed
        ? 'Son repo bütünlük kontrolü tamamlanamadı. Ayrıntı: Yönetim → Bakım.'
        : `Son bütünlük kontrolü ${d.corrupt ?? 0} repoda bozulma buldu. Ayrıntı: Yönetim → Bakım; onarım için yedekten geri yükleme gerekebilir (runbook).`;
    case 'ci_runner':
      return `${d.queued ?? 0} CI işi ${d.queuedSince ? `${dateTime(d.queuedSince)} saatinden` : 'bir süredir'} beri sırada ve çevrimiçi çalıştırıcı yok. Runner servisini kontrol edin (kurulum kılavuzu §11, Yönetim → CI).`;
  }
}
