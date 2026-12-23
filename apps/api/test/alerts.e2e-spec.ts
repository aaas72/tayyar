import { utimesSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import { SystemAlertListSchema, type SystemAlertList } from '@tayyar/shared';
import type { PrismaClient, User } from '../src/generated/prisma/client.js';
import { ALERT_REMINDER_MS } from '../src/modules/alerts/alerts.js';
import { AlertsService } from '../src/modules/alerts/alerts.service.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';
import { migratorClient } from './helpers/db.js';
import { lockOutbox, OUTBOX_LOCK_WAIT_MS } from './helpers/outbox-lock.js';

/** Phase 10 plan P10-07, J7: alerts open, escalate, remind and resolve; ADMINs get one e-mail per change. */
// Every alert change mails each ACTIVE ADMIN of the shared e2e database, and
// test users are never deleted: over 1000 ADMINs by now, so a change writes
// that many outbox rows. Alone the slowest test takes ~3 s; next to the other
// files it went past the 5 s default (Phase 18 full runs).
describe('System alerts (e2e)', { timeout: 30_000 }, () => {
  let t: TestApp;
  let migrator: PrismaClient;
  let alerts: AlertsService;
  let admin: User;
  let suspendedAdmin: User;
  const s: Record<string, ReturnType<typeof as>> = {};
  // Shares the e-mail outbox with other files: one at a time.
  let unlock = (): void => undefined;

  const list = async (who = s.admin!): Promise<SystemAlertList> => SystemAlertListSchema.parse((await who.get('/api/v1/admin/alerts').expect(200)).body);
  /** system_alert e-mails to our ADMIN, oldest first, as "event:kind:severity". */
  const mails = async () =>
    (await migrator.emailOutbox.findMany({ where: { template: 'system_alert', recipientId: admin.id }, orderBy: { createdAt: 'asc' } })).map((m) => {
      const p = m.payload as { event: string; kind: string; severity: string };
      return `${p.event}:${p.kind}:${p.severity}`;
    });
  const auditFor = async (alertId: string) =>
    (await migrator.auditLog.findMany({ where: { action: { startsWith: 'system.alert.' }, metadata: { path: ['alertId'], equals: alertId } }, orderBy: { seq: 'asc' } })).map((a) => a.action);

  beforeAll(async () => {
    unlock = await lockOutbox();
    t = await createTestApp({ SCHEDULER_ENABLED: false, ALERT_BACKUP_MAX_AGE_HOURS: 0, SMTP_HOST: 'mail.example.invalid', SMTP_PORT: 2525, SMTP_SECURITY: 'starttls', MAIL_FROM: 'git@example.invalid' });
    migrator = migratorClient();
    alerts = t.app.get(AlertsService);
    // Alerts are global: this file owns the table in the e2e database (ADR-054).
    await migrator.systemAlert.deleteMany();
    const [auditor, user] = await Promise.all([createUser(t, { role: 'AUDITOR' }), createUser(t)]);
    [admin, suspendedAdmin] = await Promise.all([createUser(t, { role: 'ADMIN' }), createUser(t, { role: 'ADMIN', status: 'SUSPENDED' })]);
    for (const [k, u] of [['admin', admin], ['auditor', auditor], ['user', user]] as const) s[k] = as(t, await activeSession(t, u));
  }, OUTBOX_LOCK_WAIT_MS);

  afterAll(async () => {
    await migrator.systemAlert.deleteMany();
    // Every ACTIVE ADMIN of the shared database got these (hundreds): drop
    // them before the next file's sender would work through them.
    await migrator.emailOutbox.deleteMany({ where: { template: 'system_alert' } });
    await migrator.$disconnect();
    await t.close();
    unlock();
  });

  it('ADMIN and AUDITOR read the list; USER 403, anonymous 401', async () => {
    await list(s.admin);
    await list(s.auditor);
    await s.user!.get('/api/v1/admin/alerts').expect(403);
    await request(t.http).get('/api/v1/admin/alerts').expect(401);
  });

  it('opens once, escalates, reminds after 24 h, resolves; e-mail and audit on each change', async () => {
    const t0 = new Date('2027-01-04T08:00:00Z');
    const at = (ms: number) => new Date(t0.getTime() + ms);

    expect((await alerts.apply([{ kind: 'storage', severity: 'warning', details: { usedPercent: 82, storageFull: false } }], t0)).map((c) => c.type)).toEqual(['open']);
    let l = await list();
    expect(l.open).toHaveLength(1);
    expect(l.open[0]).toMatchObject({ kind: 'storage', severity: 'warning', resolvedAt: null, details: { usedPercent: 82 } });
    const id = l.open[0]!.id;
    expect(await mails()).toEqual(['opened:storage:warning']);

    // Same condition 15 minutes later, new number: row updated, no e-mail.
    expect((await alerts.apply([{ kind: 'storage', severity: 'warning', details: { usedPercent: 83, storageFull: false } }], at(15 * 60_000))).map((c) => c.type)).toEqual(['update']);
    expect((await list()).open[0]!.details.usedPercent).toBe(83);
    expect(await mails()).toEqual(['opened:storage:warning']);

    // Critical: escalated, one more e-mail.
    expect((await alerts.apply([{ kind: 'storage', severity: 'critical', details: { usedPercent: 91, storageFull: false } }], at(30 * 60_000))).map((c) => c.type)).toEqual(['escalate']);
    expect(await mails()).toEqual(['opened:storage:warning', 'escalated:storage:critical']);

    // Still open a day later: one reminder, then quiet again.
    await alerts.apply([{ kind: 'storage', severity: 'critical', details: { usedPercent: 91, storageFull: false } }], at(30 * 60_000 + ALERT_REMINDER_MS - 60_000));
    await alerts.apply([{ kind: 'storage', severity: 'critical', details: { usedPercent: 91, storageFull: false } }], at(30 * 60_000 + ALERT_REMINDER_MS));
    await alerts.apply([{ kind: 'storage', severity: 'critical', details: { usedPercent: 91, storageFull: false } }], at(45 * 60_000 + ALERT_REMINDER_MS));
    expect(await mails()).toEqual(['opened:storage:warning', 'escalated:storage:critical', 'reminder:storage:critical']);

    // Gone: resolved, listed under recent, audit has both ends.
    expect((await alerts.apply([], at(ALERT_REMINDER_MS + HOUR))).map((c) => c.type)).toEqual(['resolve']);
    l = SystemAlertListSchema.parse((await s.admin!.get('/api/v1/admin/alerts').expect(200)).body);
    expect(l.open).toEqual([]);
    expect(await mails()).toEqual(['opened:storage:warning', 'escalated:storage:critical', 'reminder:storage:critical', 'resolved:storage:critical']);
    expect(await auditFor(id)).toEqual(['system.alert.opened', 'system.alert.resolved']);
    const row = await migrator.systemAlert.findUniqueOrThrow({ where: { id } });
    expect(row.resolvedAt).toEqual(at(ALERT_REMINDER_MS + HOUR));

    // Only ACTIVE ADMINs are mailed.
    expect(await migrator.emailOutbox.count({ where: { template: 'system_alert', recipientId: suspendedAdmin.id } })).toBe(0);
  });

  it('a new episode of the same kind is a new row', async () => {
    const t1 = new Date('2027-01-10T08:00:00Z');
    await alerts.apply([{ kind: 'email_failed', severity: 'warning', details: { failed: 1 } }], t1);
    await alerts.apply([], new Date(t1.getTime() + HOUR));
    await alerts.apply([{ kind: 'email_failed', severity: 'warning', details: { failed: 2 } }], new Date(t1.getTime() + 2 * HOUR));
    const rows = await migrator.systemAlert.findMany({ where: { kind: 'email_failed' }, orderBy: { openedAt: 'asc' } });
    expect(rows.map((r) => r.resolvedAt === null)).toEqual([false, true]);
    await alerts.apply([], new Date(t1.getTime() + 3 * HOUR));
  });

  it('the database allows one open alert per kind', async () => {
    const now = new Date();
    await migrator.systemAlert.create({ data: { kind: 'reconcile', severity: 'warning', openedAt: now, lastNotifiedAt: now } });
    await expect(migrator.systemAlert.create({ data: { kind: 'reconcile', severity: 'warning', openedAt: now, lastNotifiedAt: now } })).rejects.toThrow();
    await expect(migrator.systemAlert.create({ data: { kind: 'other', severity: 'warning', openedAt: now, lastNotifiedAt: now } })).rejects.toThrow();
    await migrator.systemAlert.deleteMany({ where: { kind: 'reconcile' } });
    // Phase 12: the CI runner alert is a known kind.
    await migrator.systemAlert.create({ data: { kind: 'ci_runner', severity: 'warning', openedAt: now, lastNotifiedAt: now } });
    await migrator.systemAlert.deleteMany({ where: { kind: 'ci_runner' } });
  });

  it('CI: no waiting is reported while a runner is online', async () => {
    const now = new Date();
    await migrator.ciRunner.upsert({ where: { name: 'alerts-e2e' }, create: { name: 'alerts-e2e', version: 't', maxJobs: 1, lastSeenAt: now }, update: { lastSeenAt: now } });
    try {
      expect((await alerts.snapshot(now)).ciWaiting).toBeNull();
    } finally {
      await migrator.ciRunner.delete({ where: { name: 'alerts-e2e' } });
    }
  });

  it('evaluate reads the real state: a write freeze older than 30 minutes opens an alert', async () => {
    const freeze = join(t.gitRoot, 'write-freeze');
    writeFileSync(freeze, 'test\n');
    const old = new Date(Date.now() - 31 * 60_000);
    utimesSync(freeze, old, old);
    try {
      const opened = await alerts.evaluate(new Date());
      expect(opened.some((c) => c.type === 'open' && c.condition.kind === 'write_freeze')).toBe(true);
      const since = (await list()).open.find((a) => a.kind === 'write_freeze')?.details.frozenSince;
      expect(Math.abs(new Date(since!).getTime() - old.getTime())).toBeLessThan(2_000);
    } finally {
      rmSync(freeze, { force: true });
    }
    const resolved = await alerts.evaluate(new Date());
    expect(resolved.some((c) => c.type === 'resolve' && c.alert.kind === 'write_freeze')).toBe(true);
    // Whatever else the shared database holds right now is not this test's business.
    await alerts.apply([], new Date());
    // Other alerts this opens e-mail every ADMIN of the shared database (hundreds).
  }, 60_000);
});

const HOUR = 3_600_000;
