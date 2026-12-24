/**
 * Dependency security alerts (ADR-074): what the "Security" tab, the
 * administration card and the summary read and send.
 */
import { z } from 'zod';

export const SECURITY_ALERT_STATES = ['open', 'fixed', 'dismissed'] as const;
export const SecurityAlertStateSchema = z.enum(SECURITY_ALERT_STATES);
export type SecurityAlertState = z.infer<typeof SecurityAlertStateSchema>;

/** ADR-074 §5: why an alert was dismissed. */
export const DISMISS_REASONS = ['not_used', 'risk_accepted', 'false_positive', 'no_fix'] as const;
export const DismissReasonSchema = z.enum(DISMISS_REASONS);
export type DismissReason = z.infer<typeof DismissReasonSchema>;
export const DISMISS_NOTE_MAX = 500;

export const SECURITY_ALERT_PAGE_SIZE = 50;
/** Advisory data older than this is flagged in the administration card (ADR-074, results). */
export const ADVISORY_STALE_DAYS = 7;
/** Largest archive an ADMIN may upload (ADR-074 §2). */
export const ADVISORY_UPLOAD_MAX_BYTES = 512 * 1024 * 1024;

export const SecurityAlertListQuerySchema = z.strictObject({
  state: SecurityAlertStateSchema.default('open'),
  severity: z.enum(['critical', 'high', 'moderate', 'low', 'unknown']).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});

export const SecurityAlertSchema = z.object({
  id: z.string(),
  state: SecurityAlertStateSchema,
  severity: z.enum(['critical', 'high', 'moderate', 'low', 'unknown']),
  ecosystem: z.enum(['npm', 'PyPI']),
  packageName: z.string(),
  /** affected versions found in the file */
  versions: z.array(z.string()),
  /** lowest fixing version; null = no fix known */
  fixedVersion: z.string().nullable(),
  manifestPath: z.string(),
  advisory: z.object({
    id: z.string(),
    aliases: z.array(z.string()),
    /** empty when the advisory is no longer in the database */
    summary: z.string(),
    malicious: z.boolean(),
  }),
  createdAt: z.string(),
  updatedAt: z.string(),
  fixedAt: z.string().nullable(),
  dismissed: z.object({ reason: DismissReasonSchema, note: z.string().nullable(), by: z.string(), at: z.string() }).nullable(),
});
export type SecurityAlert = z.infer<typeof SecurityAlertSchema>;

export const ManifestSchema = z.object({
  path: z.string(),
  ecosystem: z.enum(['npm', 'PyPI']),
  packages: z.number().int(),
  /** why the file was not read; null = read */
  error: z.enum(['invalid', 'too_many_packages', 'too_large', 'too_many_files']).nullable(),
});
export type Manifest = z.infer<typeof ManifestSchema>;

export const SecurityAlertListSchema = z.object({
  items: z.array(SecurityAlertSchema),
  page: z.number().int(),
  pageSize: z.number().int(),
  total: z.number().int(),
  counts: z.object({ open: z.number().int(), fixed: z.number().int(), dismissed: z.number().int() }),
  /** open alerts by severity */
  severities: z.object({ critical: z.number().int(), high: z.number().int(), moderate: z.number().int(), low: z.number().int(), unknown: z.number().int() }),
  /** the last scan of the default branch; null = not scanned yet */
  scan: z
    .object({
      state: z.enum(['queued', 'running', 'ready', 'failed']),
      scannedAt: z.string().nullable(),
      commit: z.string().nullable(),
      manifests: z.array(ManifestSchema),
      error: z.string().nullable(),
    })
    .nullable(),
  /** when the advisory data of each ecosystem was last updated; null = never */
  database: z.array(z.object({ ecosystem: z.enum(['npm', 'PyPI']), importedAt: z.string().nullable(), /** older than ADVISORY_STALE_DAYS */ stale: z.boolean() })),
  viewer: z.object({ canManage: z.boolean() }),
});
export type SecurityAlertList = z.infer<typeof SecurityAlertListSchema>;

/** `reason` is taken: it is the ADMIN override's reason (ADR-026). */
export const DismissSecurityAlertSchema = z.strictObject({
  dismissedReason: DismissReasonSchema,
  note: z.string().trim().max(DISMISS_NOTE_MAX).optional(),
});
export type DismissSecurityAlert = z.infer<typeof DismissSecurityAlertSchema>;

export const AdvisorySourceSchema = z.object({
  ecosystem: z.enum(['npm', 'PyPI']),
  source: z.enum(['online', 'upload', 'cli']).nullable(),
  importedAt: z.string().nullable(),
  importedBy: z.string().nullable(),
  advisoryCount: z.number().int(),
  lastAttemptAt: z.string().nullable(),
  lastError: z.string().nullable(),
  /** never imported or older than ADVISORY_STALE_DAYS */
  stale: z.boolean(),
});
export type AdvisorySource = z.infer<typeof AdvisorySourceSchema>;

export const AdvisoryStatusSchema = z.object({
  sources: z.array(AdvisorySourceSchema),
  /** online download configured (ADVISORY_SYNC_ENABLED) */
  online: z.boolean(),
  /** an import is running now */
  busy: z.boolean(),
});
export type AdvisoryStatus = z.infer<typeof AdvisoryStatusSchema>;

export const AdvisoryImportResultSchema = z.object({ ecosystem: z.enum(['npm', 'PyPI']), advisories: z.number().int(), skipped: z.number().int() });
export type AdvisoryImportResult = z.infer<typeof AdvisoryImportResultSchema>;

export const SecuritySummarySchema = z.object({
  items: z.array(
    z.object({
      repository: z.string(),
      critical: z.number().int(),
      high: z.number().int(),
      moderate: z.number().int(),
      low: z.number().int(),
      unknown: z.number().int(),
      scannedAt: z.string().nullable(),
    }),
  ),
  /** repositories with dependencies scanned */
  scanned: z.number().int(),
});
export type SecuritySummary = z.infer<typeof SecuritySummarySchema>;
