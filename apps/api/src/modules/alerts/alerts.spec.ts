import { ALERT_REMINDER_MS, CI_RUNNER_ALERT_MS, WRITE_FREEZE_ALERT_MS, alertConditions, notifies, planAlerts, reconcileFindings, type AlertCondition, type AlertSnapshot, type OpenAlert } from './alerts.js';

const NOW = new Date('2026-12-08T12:00:00Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const HOUR = 3_600_000;

/** Everything fine: recent backup, verified chain, no failures. */
const healthy: AlertSnapshot = {
  usedPercent: 40,
  storageFull: false,
  freezeSince: null,
  lastBackup: { status: 'SUCCEEDED', at: ago(2 * HOUR) },
  lastSuccessfulBackupAt: ago(2 * HOUR),
  lastAuditVerify: { ok: true, firstBadSeq: null },
  failedEmails24h: 0,
  lastReconcile: { failed: false, findings: 0 },
  ciWaiting: null,
  lastFsck: { failed: false, corrupt: 0 },
};
const OPTS = { backupMaxAgeHours: 26 };
const kinds = (s: Partial<AlertSnapshot>, opts = OPTS) => alertConditions({ ...healthy, ...s }, opts, NOW).map((c) => `${c.kind}:${c.severity}`);

describe('alertConditions (ADR-056 §7)', () => {
  it('repo integrity (ADR-081): damage is critical, a check that could not finish is a warning, no check yet is quiet', () => {
    expect(kinds({ lastFsck: { failed: false, corrupt: 2 } })).toEqual(['repo_integrity:critical']);
    expect(kinds({ lastFsck: { failed: true, corrupt: 0 } })).toEqual(['repo_integrity:warning']);
    expect(kinds({ lastFsck: null })).toEqual([]);
    expect(alertConditions({ ...healthy, lastFsck: { failed: false, corrupt: 2 } }, OPTS, NOW)[0]?.details).toEqual({ corrupt: 2 });
  });

  it('raises nothing when all is well', () => {
    expect(kinds({})).toEqual([]);
  });

  it('disk: warning from 80 %, critical from 90 % or below the free-space floor', () => {
    expect(kinds({ usedPercent: 79.9 })).toEqual([]);
    expect(kinds({ usedPercent: 80 })).toEqual(['storage:warning']);
    expect(kinds({ usedPercent: 90 })).toEqual(['storage:critical']);
    expect(kinds({ usedPercent: 50, storageFull: true })).toEqual(['storage:critical']);
    expect(alertConditions({ ...healthy, usedPercent: 85.5 }, OPTS, NOW)[0]!.details).toEqual({ usedPercent: 85.5, storageFull: false });
  });

  it('write freeze: only after 30 minutes', () => {
    expect(kinds({ freezeSince: ago(WRITE_FREEZE_ALERT_MS - 1_000) })).toEqual([]);
    expect(kinds({ freezeSince: ago(WRITE_FREEZE_ALERT_MS) })).toEqual(['write_freeze:critical']);
  });

  it('backup: failed last run is critical, older than the limit or none is a warning, 0 turns it off', () => {
    expect(kinds({ lastBackup: { status: 'FAILED', at: ago(HOUR) } })).toEqual(['backup:critical']);
    expect(kinds({ lastSuccessfulBackupAt: ago(26 * HOUR) })).toEqual([]);
    expect(kinds({ lastSuccessfulBackupAt: ago(26 * HOUR + 1_000) })).toEqual(['backup:warning']);
    expect(kinds({ lastBackup: null, lastSuccessfulBackupAt: null })).toEqual(['backup:warning']);
    expect(kinds({ lastBackup: { status: 'FAILED', at: ago(HOUR) }, lastSuccessfulBackupAt: null }, { backupMaxAgeHours: 0 })).toEqual([]);
    const [failed] = alertConditions({ ...healthy, lastBackup: { status: 'FAILED', at: ago(HOUR) } }, OPTS, NOW);
    expect(failed!.details).toEqual({ lastFailed: true, lastSuccessAt: ago(2 * HOUR).toISOString() });
  });

  it('audit chain, failed e-mails and reconcile findings', () => {
    expect(kinds({ lastAuditVerify: { ok: false, firstBadSeq: '42' } })).toEqual(['audit_chain:critical']);
    expect(kinds({ lastAuditVerify: null })).toEqual([]);
    expect(kinds({ failedEmails24h: 3 })).toEqual(['email_failed:warning']);
    expect(kinds({ lastReconcile: { failed: false, findings: 2 } })).toEqual(['reconcile:warning']);
    expect(kinds({ lastReconcile: { failed: true, findings: 0 } })).toEqual(['reconcile:warning']);
    expect(kinds({ lastReconcile: null })).toEqual([]);
  });

  it('CI: queued jobs and no runner online for 15 minutes (ADR-060)', () => {
    expect(kinds({ ciWaiting: { queued: 2, oldestAt: ago(CI_RUNNER_ALERT_MS - 1000) } })).toEqual([]);
    const [c] = alertConditions({ ...healthy, ciWaiting: { queued: 2, oldestAt: ago(CI_RUNNER_ALERT_MS) } }, OPTS, NOW);
    expect(c).toEqual({ kind: 'ci_runner', severity: 'warning', details: { queued: 2, queuedSince: ago(CI_RUNNER_ALERT_MS).toISOString() } });
  });
});

describe('reconcileFindings', () => {
  it('sums the list counts of an unclean report', () => {
    expect(reconcileFindings({ clean: true, missingOnDisk: { count: 9 } })).toBe(0);
    expect(
      reconcileFindings({ clean: false, missingOnDisk: { count: 1 }, strayDirectories: { count: 2 }, prHeadRepair: { count: 0 }, prHeadMissing: { count: 0 }, releasesWithoutTag: { count: 3 }, unfinishedPushes: { count: 1 } }),
    ).toBe(7);
    expect(reconcileFindings(null)).toBe(0);
    expect(reconcileFindings({ error: 'interrupted' })).toBe(0);
  });
});

describe('planAlerts', () => {
  const cond = (kind: AlertCondition['kind'], severity: AlertCondition['severity'] = 'warning', details = {}): AlertCondition => ({ kind, severity, details });
  const open = (kind: AlertCondition['kind'], severity: AlertCondition['severity'], notifiedAgo: number, details = {}): OpenAlert => ({
    id: `id-${kind}`,
    kind,
    severity,
    details,
    openedAt: ago(notifiedAgo),
    lastNotifiedAt: ago(notifiedAgo),
  });
  const types = (o: OpenAlert[], c: AlertCondition[]) => planAlerts(o, c, NOW).map((x) => `${x.type}:${x.type === 'resolve' ? x.alert.kind : x.condition.kind}`);

  it('opens new conditions and resolves the ones that are gone', () => {
    expect(types([], [cond('storage')])).toEqual(['open:storage']);
    expect(types([open('backup', 'warning', HOUR)], [])).toEqual(['resolve:backup']);
  });

  it('escalates on a higher severity, stays silent on a lower one', () => {
    expect(types([open('storage', 'warning', HOUR)], [cond('storage', 'critical')])).toEqual(['escalate:storage']);
    expect(types([open('storage', 'critical', HOUR)], [cond('storage', 'warning')])).toEqual(['update:storage']);
  });

  it('reminds after 24 hours, otherwise updates only changed numbers', () => {
    expect(types([open('email_failed', 'warning', ALERT_REMINDER_MS - 1_000, { failed: 1 })], [cond('email_failed', 'warning', { failed: 1 })])).toEqual([]);
    expect(types([open('email_failed', 'warning', HOUR, { failed: 1 })], [cond('email_failed', 'warning', { failed: 2 })])).toEqual(['update:email_failed']);
    expect(types([open('email_failed', 'warning', ALERT_REMINDER_MS, { failed: 1 })], [cond('email_failed', 'warning', { failed: 1 })])).toEqual(['remind:email_failed']);
  });

  it('only updates are silent', () => {
    const changes = planAlerts([open('backup', 'warning', HOUR), open('storage', 'warning', HOUR)], [cond('storage', 'critical'), cond('reconcile')], NOW);
    expect(changes.map((c) => [c.type, notifies(c)])).toEqual([
      ['escalate', true],
      ['open', true],
      ['resolve', true],
    ]);
  });
});
