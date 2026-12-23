import { randomBytes } from 'node:crypto';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CleanupJobs } from '../src/core/scheduler/cleanup.jobs.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { createTestApp, createUser, type TestApp } from './helpers/app.js';
import { migratorClient } from './helpers/db.js';

const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY);
const hash = () => new Uint8Array(randomBytes(32));

/** P2-13 / ADR-030: periodic cleanup with advisory locks and batches. */
describe('Scheduled cleanup (e2e)', () => {
  let t: TestApp;
  let jobs: CleanupJobs;

  beforeAll(async () => {
    t = await createTestApp({ SCHEDULER_ENABLED: false });
    jobs = t.app.get(CleanupJobs);
  });

  afterAll(async () => {
    await t.close();
  });

  async function session(userId: string, opts: { revokedAt?: Date; idleExpiresAt: Date }) {
    return t.prisma.session.create({
      data: {
        userId,
        tokenHash: hash(),
        state: 'ACTIVE',
        idleExpiresAt: opts.idleExpiresAt,
        absoluteExpiresAt: new Date(Math.max(opts.idleExpiresAt.getTime(), Date.now()) + DAY),
        revokedAt: opts.revokedAt ?? null,
      },
    });
  }

  it('deletes sessions revoked or expired more than 30 days ago, keeps the rest', async () => {
    const user = await createUser(t);
    const oldRevoked = await session(user.id, { revokedAt: daysAgo(31), idleExpiresAt: new Date(Date.now() + DAY) });
    const oldExpired = await session(user.id, { idleExpiresAt: daysAgo(31) });
    const recentRevoked = await session(user.id, { revokedAt: daysAgo(29), idleExpiresAt: new Date(Date.now() + DAY) });
    const recentExpired = await session(user.id, { idleExpiresAt: daysAgo(1) });
    const live = await session(user.id, { idleExpiresAt: new Date(Date.now() + DAY) });

    const result = await jobs.cleanupSessions();
    expect(result).toMatchObject({ job: 'sessions', ran: true });
    expect(result.deleted).toBeGreaterThanOrEqual(2);

    const left = await t.prisma.session.findMany({ where: { userId: user.id }, select: { id: true } });
    expect(left.map((s) => s.id).sort()).toEqual([recentRevoked.id, recentExpired.id, live.id].sort());
    expect(left.map((s) => s.id)).not.toContain(oldRevoked.id);
    expect(left.map((s) => s.id)).not.toContain(oldExpired.id);
  });

  it('deletes reset tokens used, revoked or expired more than 7 days ago', async () => {
    const user = await createUser(t);
    const make = (data: { usedAt?: Date; revokedAt?: Date; expiresAt: Date }) =>
      t.prisma.passwordResetToken.create({
        data: { userId: user.id, tokenHash: hash(), purpose: 'RESET', ...data },
      });
    await make({ usedAt: daysAgo(8), expiresAt: daysAgo(7) });
    await make({ revokedAt: daysAgo(8), expiresAt: daysAgo(7) });
    await make({ expiresAt: daysAgo(8) });
    const recent = await make({ usedAt: daysAgo(6), expiresAt: daysAgo(5) });
    const pending = await make({ expiresAt: new Date(Date.now() + DAY) });

    const result = await jobs.cleanupResetTokens();
    expect(result.ran).toBe(true);
    const left = await t.prisma.passwordResetToken.findMany({ where: { userId: user.id }, select: { id: true } });
    expect(left.map((r) => r.id).sort()).toEqual([recent.id, pending.id].sort());
  });

  it('deletes admin access marks older than 2 days (they only dedupe the daily audit)', async () => {
    const user = await createUser(t);
    const ns = await t.prisma.namespace.create({ data: { path: user.username, kind: 'USER', userId: user.id } });
    const slug = `r-${randomBytes(3).toString('hex')}`;
    const repo = await t.prisma.repository.create({ data: { namespaceId: ns.id, slug, activeSlug: slug, createdById: user.id } });
    const credentialId = '00000000-0000-7000-8000-00000000aaaa';
    const day = (n: number) => {
      const d = daysAgo(n);
      return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
    };
    await t.prisma.adminAccessMark.createMany({
      data: [0, 1, 2, 3, 10].map((n) => ({ credentialId, repositoryId: repo.id, day: day(n) })),
    });

    const result = await jobs.cleanupAdminAccessMarks();
    expect(result).toMatchObject({ job: 'admin_access_marks', ran: true });
    const left = await t.prisma.adminAccessMark.findMany({ where: { repositoryId: repo.id }, orderBy: { day: 'desc' } });
    expect(left.map((m) => m.day.toISOString())).toEqual([0, 1, 2].map((n) => day(n).toISOString()));
  });

  it('deletes notifications read more than 180 days ago; unread ones stay however old (ADR-042 §11)', async () => {
    const user = await createUser(t);
    const make = (readAt: Date | null, createdAt: Date) =>
      t.prisma.notification.create({ data: { userId: user.id, type: 'pull_request.merged', readAt, createdAt } });
    const oldRead = await make(daysAgo(181), daysAgo(200));
    const recentRead = await make(daysAgo(179), daysAgo(200));
    const oldUnread = await make(null, daysAgo(400));

    const result = await jobs.cleanupNotifications();
    expect(result).toMatchObject({ job: 'notifications', ran: true });
    const left = await t.prisma.notification.findMany({ where: { userId: user.id } });
    expect(left.map((n) => n.id).sort()).toEqual([recentRead.id, oldUnread.id].sort());
    expect(left.some((n) => n.id === oldRead.id)).toBe(false);
  });

  it('deletes sent and failed e-mails after 30 days; pending ones stay (ADR-048 §3)', async () => {
    const user = await createUser(t);
    // a pending row is never due here: another file's sender (email.e2e) would send it and its
    // one-shot SMTP refusal would hit this row instead of its own (Phase 19 full run)
    const make = (status: string, createdAt: Date) =>
      t.prisma.emailOutbox.create({
        data: {
          template: 'admin_test',
          toAddress: user.email,
          recipientId: user.id,
          status,
          createdAt,
          nextAttemptAt: new Date(Date.now() + 24 * 3600_000),
          ...(status === 'SENT' ? { sentAt: createdAt, payload: undefined } : { payload: {} }),
        },
      });
    await make('SENT', daysAgo(31));
    await make('FAILED', daysAgo(31));
    const recent = await make('SENT', daysAgo(29));
    const oldPending = await make('PENDING', daysAgo(40));
    const result = await jobs.cleanupEmailOutbox();
    expect(result).toMatchObject({ job: 'email_outbox', ran: true });
    const left = await t.prisma.emailOutbox.findMany({ where: { recipientId: user.id } });
    expect(left.map((r) => r.id).sort()).toEqual([recent.id, oldPending.id].sort());
    await t.prisma.emailOutbox.deleteMany({ where: { recipientId: user.id } });
  });

  it('CI: log chunks go after 30 days, finished runs (with jobs, steps, logs) after 90; statuses and unfinished runs stay (ADR-060 §12)', async () => {
    const user = await createUser(t);
    const ns = await t.prisma.namespace.create({ data: { path: user.username, kind: 'USER', userId: user.id } });
    const repo = await t.prisma.repository.create({ data: { namespaceId: ns.id, createdById: user.id, slug: 'ci', activeSlug: 'ci' } });
    let number = 0;
    const sha = 'c'.repeat(40);
    const run = async (createdAt: Date, finished: boolean) => {
      const r = await t.prisma.ciRun.create({
        data: { repositoryId: repo.id, number: ++number, sha, branch: 'main', event: 'PUSH', triggeredById: user.id, state: finished ? 'SUCCESS' : 'QUEUED', createdAt, finishedAt: finished ? createdAt : null },
      });
      const job = await t.prisma.ciJob.create({
        data: { runId: r.id, name: 'build', image: 'node:22', timeoutMinutes: 5, state: finished ? 'SUCCESS' : 'QUEUED', createdAt, finishedAt: finished ? createdAt : null, steps: { create: [{ index: 0, name: 'x', script: 'x', state: finished ? 'SUCCESS' : 'QUEUED' }] } },
      });
      await t.prisma.ciLogChunk.create({ data: { jobId: job.id, seq: 0, content: 'log\n', createdAt } });
      await t.prisma.commitStatus.create({ data: { repositoryId: repo.id, sha, context: 'ci/build', state: 'SUCCESS', ciJobId: job.id, createdAt } });
      return { run: r, job };
    };
    const ancient = await run(daysAgo(91), true);
    const old = await run(daysAgo(31), true);
    const recent = await run(daysAgo(29), true);
    const stuck = await run(daysAgo(100), false);

    expect(await jobs.cleanupCiLogs()).toMatchObject({ job: 'ci_log_chunks', ran: true });
    const chunks = await t.prisma.ciLogChunk.findMany({ where: { job: { run: { repositoryId: repo.id } } }, select: { jobId: true } });
    expect(chunks.map((c) => c.jobId)).toEqual([recent.job.id]);

    expect(await jobs.cleanupCiRuns()).toMatchObject({ job: 'ci_runs', ran: true });
    const runs = await t.prisma.ciRun.findMany({ where: { repositoryId: repo.id }, orderBy: { number: 'asc' } });
    expect(runs.map((r) => r.id)).toEqual([old.run.id, recent.run.id, stuck.run.id]);
    expect(await t.prisma.ciJob.findUnique({ where: { id: ancient.job.id } })).toBeNull();
    expect(await t.prisma.ciStep.count({ where: { jobId: ancient.job.id } })).toBe(0);
    // the commit keeps its history; the link to the deleted job is cleared
    const statuses = await t.prisma.commitStatus.findMany({ where: { repositoryId: repo.id }, orderBy: { createdAt: 'asc' } });
    expect(statuses).toHaveLength(4);
    expect(statuses.filter((x) => x.ciJobId === null)).toHaveLength(1);
    expect(statuses.map((x) => x.ciJobId)).not.toContain(ancient.job.id);
    await t.prisma.repository.delete({ where: { id: repo.id } });
  });

  it('works in batches of 1000 until done', async () => {
    const user = await createUser(t);
    await t.prisma.session.createMany({
      data: Array.from({ length: 2_100 }, () => ({
        userId: user.id,
        tokenHash: hash(),
        state: 'ACTIVE' as const,
        idleExpiresAt: daysAgo(40),
        absoluteExpiresAt: daysAgo(35),
      })),
    });
    const result = await jobs.cleanupSessions();
    expect(result.deleted).toBeGreaterThanOrEqual(2_100);
    expect(result.batches).toBeGreaterThanOrEqual(3);
    await expect(t.prisma.session.count({ where: { userId: user.id } })).resolves.toBe(0);
  });

  it('does nothing while another runner holds the job lock', async () => {
    const other: PrismaClient = migratorClient();
    const user = await createUser(t);
    const old = await session(user.id, { idleExpiresAt: daysAgo(40) });
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => (locked = resolve));
    const holder = other.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(7301001)`;
        locked();
        await held;
      },
      { timeout: 20_000 },
    );
    try {
      await lockTaken;
      const result = await jobs.cleanupSessions();
      expect(result).toMatchObject({ ran: false, deleted: 0, batches: 0 });
      await expect(t.prisma.session.count({ where: { id: old.id } })).resolves.toBe(1);
    } finally {
      release();
      await holder;
      await other.$disconnect();
    }
    expect((await jobs.cleanupSessions()).ran).toBe(true);
    await expect(t.prisma.session.count({ where: { id: old.id } })).resolves.toBe(0);
  });

  it('SCHEDULER_ENABLED=false registers no interval; true registers one', async () => {
    expect(t.app.get(SchedulerRegistry).getIntervals()).toEqual([]);
    const enabled = await createTestApp({ SCHEDULER_ENABLED: true });
    try {
      expect(enabled.app.get(SchedulerRegistry).getIntervals().sort()).toEqual(['alerts', 'archive-cache', 'audit-seal', 'audit-verify', 'cleanup', 'reconcile', 'repo-maintenance', 'repository-trash']);
    } finally {
      await enabled.close();
    }
    // code search indexes on its own interval when both are on (closed before the first tick)
    const search = await createTestApp({ SCHEDULER_ENABLED: true, CODE_SEARCH_ENABLED: true });
    try {
      expect(search.app.get(SchedulerRegistry).getIntervals()).toContain('code-search-index');
    } finally {
      await search.close();
    }
  });
});
