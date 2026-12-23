import { stat, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { AlertDetailsSchema, CI_LEASE_SECONDS, type AlertDetails, type AlertKind, type AlertSeverity, type SystemAlert, type SystemAlertList } from '@tayyar/shared';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import { ADVISORY_LOCKS } from '../../core/locks/advisory-locks.js';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { AuditService } from '../audit/audit.service.js';
import { EmailOutboxService } from '../email/email-outbox.service.js';
import { WRITE_FREEZE_FILE } from '../git/write-gate.js';
import { alertConditions, notifies, planAlerts, reconcileFindings, type AlertChange, type AlertCondition, type AlertSnapshot, type OpenAlert } from './alerts.js';

type Tx = Prisma.TransactionClient;
type Row = { id: string; kind: string; severity: string; openedAt: Date; resolvedAt: Date | null; lastNotifiedAt: Date; details: Prisma.JsonValue };

const RECENT_DAYS = 7;
const RECENT_LIMIT = 20;
const EVENT: Record<Exclude<AlertChange['type'], 'update'>, string> = { open: 'opened', escalate: 'escalated', remind: 'reminder', resolve: 'resolved' };

/** Built-in alerts (ADR-056 §7): state in system_alerts, e-mail to ADMINs, audit on open and resolve. */
@Injectable()
export class AlertsService {
  private readonly logger = new Logger('Alerts');

  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: EmailOutboxService,
    private readonly audit: AuditService,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Reads the current state, then applies the conditions that hold. */
  async evaluate(now: Date = this.clock.now()): Promise<AlertChange[]> {
    const conditions = alertConditions(await this.snapshot(now), { backupMaxAgeHours: this.config.ALERT_BACKUP_MAX_AGE_HOURS }, now);
    return this.apply(conditions, now);
  }

  async snapshot(now: Date): Promise<AlertSnapshot> {
    const root = this.config.GIT_STORAGE_ROOT;
    const since = new Date(now.getTime() - 24 * 3_600_000);
    const finished = { status: { not: 'RUNNING' } } as const;
    const [fs, freeze, lastBackup, lastSuccess, lastVerify, failedEmails, lastReconcile, ciWaiting, lastFsck] = await Promise.all([
      statfs(root),
      stat(join(root, WRITE_FREEZE_FILE)).then((s) => s.mtime, () => null),
      this.prisma.maintenanceRun.findFirst({ where: { kind: 'backup', ...finished }, orderBy: { startedAt: 'desc' } }),
      this.prisma.maintenanceRun.findFirst({ where: { kind: 'backup', status: 'SUCCEEDED' }, orderBy: { startedAt: 'desc' } }),
      this.prisma.maintenanceRun.findFirst({ where: { kind: 'audit_verify', ...finished }, orderBy: { startedAt: 'desc' } }),
      this.prisma.emailOutbox.count({ where: { status: 'FAILED', createdAt: { gte: since } } }),
      this.prisma.maintenanceRun.findFirst({ where: { kind: 'reconcile', ...finished }, orderBy: { startedAt: 'desc' } }),
      this.ciWaiting(now),
      this.prisma.maintenanceRun.findFirst({ where: { kind: 'repo_fsck', ...finished }, orderBy: { startedAt: 'desc' } }),
    ]);
    // Like df and the admin overview: used / (used + available to unprivileged users).
    const used = (fs.blocks - fs.bfree) * fs.bsize;
    const free = fs.bavail * fs.bsize;
    const verifySummary = (lastVerify?.summary ?? {}) as { firstBadSeq?: unknown };
    return {
      usedPercent: used + free > 0 ? Math.round((used / (used + free)) * 1000) / 10 : 0,
      storageFull: this.config.GIT_MIN_FREE_BYTES > 0 && free < this.config.GIT_MIN_FREE_BYTES,
      freezeSince: freeze,
      lastBackup: lastBackup ? { status: lastBackup.status as 'SUCCEEDED' | 'FAILED', at: lastBackup.finishedAt ?? lastBackup.startedAt } : null,
      lastSuccessfulBackupAt: lastSuccess ? (lastSuccess.finishedAt ?? lastSuccess.startedAt) : null,
      lastAuditVerify: lastVerify
        ? { ok: lastVerify.status === 'SUCCEEDED', firstBadSeq: typeof verifySummary.firstBadSeq === 'string' ? verifySummary.firstBadSeq : null }
        : null,
      failedEmails24h: failedEmails,
      lastReconcile: lastReconcile ? { failed: lastReconcile.status === 'FAILED', findings: reconcileFindings(lastReconcile.summary) } : null,
      ciWaiting,
      lastFsck: lastFsck ? { failed: lastFsck.status === 'FAILED', corrupt: Number((lastFsck.summary as { corrupt?: unknown } | null)?.corrupt) || 0 } : null,
    };
  }

  /** Queued CI jobs while no runner has been seen within the lease time (ADR-060 §5). */
  private async ciWaiting(now: Date): Promise<AlertSnapshot['ciWaiting']> {
    const online = await this.prisma.ciRunner.count({ where: { lastSeenAt: { gte: new Date(now.getTime() - CI_LEASE_SECONDS * 1000) } } });
    if (online > 0) return null;
    const agg = await this.prisma.ciJob.aggregate({ where: { state: 'QUEUED' }, _count: { _all: true }, _min: { createdAt: true } });
    return agg._count._all > 0 && agg._min.createdAt ? { queued: agg._count._all, oldestAt: agg._min.createdAt } : null;
  }

  /** Opens, updates and resolves alerts; one evaluation at a time (advisory lock). */
  async apply(conditions: AlertCondition[], now: Date = this.clock.now()): Promise<AlertChange[]> {
    const changes = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${ADVISORY_LOCKS.alerts})`;
      const open = (await tx.systemAlert.findMany({ where: { resolvedAt: null } })).map(toOpen);
      const planned = planAlerts(open, conditions, now);
      const admins = planned.some(notifies)
        ? await tx.user.findMany({ where: { systemRole: 'ADMIN', status: 'ACTIVE' }, select: { id: true, username: true, email: true } })
        : [];
      for (const change of planned) await this.write(tx, change, now, admins);
      return planned;
    });
    for (const c of changes) {
      if (c.type === 'open' || c.type === 'escalate') this.logger.warn(`alert ${c.type === 'open' ? 'opened' : 'escalated'}: ${c.condition.kind} (${c.condition.severity})`);
      if (c.type === 'resolve') this.logger.log(`alert resolved: ${c.alert.kind}`);
    }
    return changes;
  }

  private async write(tx: Tx, change: AlertChange, now: Date, admins: { id: string; username: string; email: string }[]): Promise<void> {
    let alert: { id: string; kind: AlertKind; severity: AlertSeverity; openedAt: Date; details: AlertDetails };
    switch (change.type) {
      case 'open': {
        const c = change.condition;
        const row = await tx.systemAlert.create({ data: { kind: c.kind, severity: c.severity, openedAt: now, lastNotifiedAt: now, details: c.details as Prisma.InputJsonObject } });
        alert = { ...c, id: row.id, openedAt: now };
        await this.audit.record(tx, { action: 'system.alert.opened', actor: { type: 'SYSTEM' }, metadata: { alertId: row.id, kind: c.kind, severity: c.severity } });
        break;
      }
      case 'escalate':
      case 'remind':
      case 'update': {
        const c = change.condition;
        await tx.systemAlert.update({
          where: { id: change.alert.id },
          data: { severity: c.severity, details: c.details as Prisma.InputJsonObject, ...(change.type === 'update' ? {} : { lastNotifiedAt: now }) },
        });
        alert = { ...c, id: change.alert.id, openedAt: change.alert.openedAt };
        break;
      }
      case 'resolve': {
        await tx.systemAlert.update({ where: { id: change.alert.id }, data: { resolvedAt: now } });
        alert = change.alert;
        await this.audit.record(tx, { action: 'system.alert.resolved', actor: { type: 'SYSTEM' }, metadata: { alertId: alert.id, kind: alert.kind, severity: alert.severity } });
        break;
      }
    }
    if (change.type === 'update') return;
    for (const admin of admins) {
      await this.outbox.enqueue(tx, {
        template: 'system_alert',
        to: admin.email,
        recipientId: admin.id,
        payload: {
          username: admin.username,
          event: EVENT[change.type],
          kind: alert.kind,
          severity: alert.severity,
          openedAt: alert.openedAt.toISOString(),
          details: alert.details as Prisma.InputJsonObject,
        },
      });
    }
  }

  /** Open alerts and those resolved in the last 7 days. */
  async list(now: Date = this.clock.now()): Promise<SystemAlertList> {
    const [open, recent] = await Promise.all([
      this.prisma.systemAlert.findMany({ where: { resolvedAt: null }, orderBy: { openedAt: 'desc' } }),
      this.prisma.systemAlert.findMany({
        where: { resolvedAt: { gte: new Date(now.getTime() - RECENT_DAYS * 24 * 3_600_000) } },
        orderBy: { resolvedAt: 'desc' },
        take: RECENT_LIMIT,
      }),
    ]);
    return { open: open.map(toDto), recent: recent.map(toDto) };
  }
}

function toOpen(row: Row): OpenAlert {
  return { id: row.id, kind: row.kind as AlertKind, severity: row.severity as AlertSeverity, openedAt: row.openedAt, lastNotifiedAt: row.lastNotifiedAt, details: AlertDetailsSchema.parse(row.details) };
}

function toDto(row: Row): SystemAlert {
  return {
    id: row.id,
    kind: row.kind as AlertKind,
    severity: row.severity as AlertSeverity,
    openedAt: row.openedAt.toISOString(),
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
    details: AlertDetailsSchema.parse(row.details),
  };
}
