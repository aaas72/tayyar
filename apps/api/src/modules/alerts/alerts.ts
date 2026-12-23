import { storageLevel, type AlertDetails, type AlertKind, type AlertSeverity } from '@tayyar/shared';

/** ADR-056 §7: evaluated every 15 minutes; an open alert is e-mailed again after 24 hours. */
export const ALERT_EVALUATE_INTERVAL_MS = 15 * 60_000;
export const ALERT_REMINDER_MS = 24 * 3_600_000;
/** A backup holds the write freeze for seconds; half an hour means it was left behind. */
export const WRITE_FREEZE_ALERT_MS = 30 * 60_000;
/** CI: a job may wait this long for a runner before the ADMINs hear that none is online. */
export const CI_RUNNER_ALERT_MS = 15 * 60_000;

export interface AlertCondition {
  kind: AlertKind;
  severity: AlertSeverity;
  details: AlertDetails;
}

export interface OpenAlert extends AlertCondition {
  id: string;
  openedAt: Date;
  lastNotifiedAt: Date;
}

/** What the evaluation reads; collected by AlertsService, judged here. */
export interface AlertSnapshot {
  usedPercent: number;
  storageFull: boolean;
  /** mtime of GIT_STORAGE_ROOT/write-freeze, null when there is none */
  freezeSince: Date | null;
  /** newest finished backup run */
  lastBackup: { status: 'SUCCEEDED' | 'FAILED'; at: Date } | null;
  lastSuccessfulBackupAt: Date | null;
  /** newest finished audit verification */
  lastAuditVerify: { ok: boolean; firstBadSeq: string | null } | null;
  failedEmails24h: number;
  /** newest finished reconcile run */
  lastReconcile: { failed: boolean; findings: number } | null;
  /** newest finished integrity check (ADR-081) */
  lastFsck: { failed: boolean; corrupt: number } | null;
  /** queued CI jobs and the oldest one's creation, when no runner is online; null otherwise */
  ciWaiting: { queued: number; oldestAt: Date } | null;
}

export interface AlertOptions {
  /** 0 = no backup alert */
  backupMaxAgeHours: number;
}

/** The conditions that hold now. Pure: thresholds are tested on their own. */
export function alertConditions(s: AlertSnapshot, opts: AlertOptions, now: Date): AlertCondition[] {
  const out: AlertCondition[] = [];
  const level = storageLevel(s.usedPercent);
  if (level !== 'ok' || s.storageFull) {
    out.push({ kind: 'storage', severity: level === 'critical' || s.storageFull ? 'critical' : 'warning', details: { usedPercent: s.usedPercent, storageFull: s.storageFull } });
  }
  if (s.freezeSince && now.getTime() - s.freezeSince.getTime() >= WRITE_FREEZE_ALERT_MS) {
    out.push({ kind: 'write_freeze', severity: 'critical', details: { frozenSince: s.freezeSince.toISOString() } });
  }
  if (opts.backupMaxAgeHours > 0) {
    const lastSuccessAt = s.lastSuccessfulBackupAt?.toISOString() ?? null;
    if (s.lastBackup?.status === 'FAILED') {
      out.push({ kind: 'backup', severity: 'critical', details: { lastFailed: true, lastSuccessAt } });
    } else if (!s.lastSuccessfulBackupAt || now.getTime() - s.lastSuccessfulBackupAt.getTime() > opts.backupMaxAgeHours * 3_600_000) {
      out.push({ kind: 'backup', severity: 'warning', details: { lastSuccessAt, maxAgeHours: opts.backupMaxAgeHours } });
    }
  }
  if (s.lastAuditVerify && !s.lastAuditVerify.ok) {
    out.push({ kind: 'audit_chain', severity: 'critical', details: { firstBadSeq: s.lastAuditVerify.firstBadSeq } });
  }
  if (s.failedEmails24h > 0) {
    out.push({ kind: 'email_failed', severity: 'warning', details: { failed: s.failedEmails24h } });
  }
  if (s.lastReconcile && (s.lastReconcile.failed || s.lastReconcile.findings > 0)) {
    out.push({ kind: 'reconcile', severity: 'warning', details: s.lastReconcile.failed ? { runFailed: true } : { findings: s.lastReconcile.findings } });
  }
  if (s.lastFsck && (s.lastFsck.failed || s.lastFsck.corrupt > 0)) {
    out.push({ kind: 'repo_integrity', severity: s.lastFsck.failed ? 'warning' : 'critical', details: s.lastFsck.failed ? { runFailed: true } : { corrupt: s.lastFsck.corrupt } });
  }
  if (s.ciWaiting && s.ciWaiting.queued > 0 && now.getTime() - s.ciWaiting.oldestAt.getTime() >= CI_RUNNER_ALERT_MS) {
    out.push({ kind: 'ci_runner', severity: 'warning', details: { queued: s.ciWaiting.queued, queuedSince: s.ciWaiting.oldestAt.toISOString() } });
  }
  return out;
}

/** Findings in a reconcile summary (maintenance_runs.summary, see reconcileSummary). */
export function reconcileFindings(summary: unknown): number {
  if (!summary || typeof summary !== 'object') return 0;
  const s = summary as Record<string, unknown>;
  if (s.clean === true) return 0;
  let total = 0;
  for (const key of ['missingOnDisk', 'strayDirectories', 'prHeadRepair', 'prHeadMissing', 'releasesWithoutTag', 'unfinishedPushes']) {
    const count = (s[key] as { count?: unknown } | undefined)?.count;
    if (typeof count === 'number' && count > 0) total += count;
  }
  return total;
}

export type AlertChange =
  /** new alert: insert, audit, e-mail */
  | { type: 'open'; condition: AlertCondition }
  /** severity went up: update, e-mail */
  | { type: 'escalate'; alert: OpenAlert; condition: AlertCondition }
  /** still open after 24 h without an e-mail: e-mail again */
  | { type: 'remind'; alert: OpenAlert; condition: AlertCondition }
  /** same alert, new numbers or a lower severity: update only */
  | { type: 'update'; alert: OpenAlert; condition: AlertCondition }
  /** the condition is gone: resolve, audit, e-mail */
  | { type: 'resolve'; alert: OpenAlert };

const RANK: Record<AlertSeverity, number> = { warning: 1, critical: 2 };
const sameDetails = (a: AlertDetails, b: AlertDetails) => JSON.stringify(a) === JSON.stringify(b);

/** Turns open alerts and current conditions into changes. Pure. */
export function planAlerts(open: OpenAlert[], conditions: AlertCondition[], now: Date): AlertChange[] {
  const changes: AlertChange[] = [];
  const byKind = new Map(open.map((a) => [a.kind, a]));
  for (const condition of conditions) {
    const alert = byKind.get(condition.kind);
    byKind.delete(condition.kind);
    if (!alert) changes.push({ type: 'open', condition });
    else if (RANK[condition.severity] > RANK[alert.severity]) changes.push({ type: 'escalate', alert, condition });
    else if (now.getTime() - alert.lastNotifiedAt.getTime() >= ALERT_REMINDER_MS) changes.push({ type: 'remind', alert, condition });
    else if (condition.severity !== alert.severity || !sameDetails(condition.details, alert.details)) changes.push({ type: 'update', alert, condition });
  }
  for (const alert of byKind.values()) changes.push({ type: 'resolve', alert });
  return changes;
}

/** Changes that e-mail the ADMINs. */
export const notifies = (c: AlertChange): boolean => c.type !== 'update';
