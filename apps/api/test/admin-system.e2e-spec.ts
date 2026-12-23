import { randomBytes } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import { AdminProjectListSchema, storageLevel, SystemStatusSchema, type SystemStatus } from '@tayyar/shared';
import type { PrismaClient, User } from '../src/generated/prisma/client.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';
import { lockOutbox, OUTBOX_LOCK_WAIT_MS } from './helpers/outbox-lock.js';
import { migratorClient } from './helpers/db.js';

/** Phase 9 plan §3, I1: the admin overview and the project list; ADMIN and AUDITOR read, nobody else. */
describe('Admin system overview (e2e)', () => {
  let t: TestApp;
  let full: TestApp;
  let migrator: PrismaClient;
  let admin: User;
  let auditor: User;
  let user: User;
  const s: Record<string, ReturnType<typeof as>> = {};

  const status = async (who = s.admin!): Promise<SystemStatus> => SystemStatusSchema.parse((await who.get('/api/v1/admin/system').expect(200)).body);

  // Shares the e-mail outbox with other files: one at a time.
  let unlock = (): void => undefined;

  beforeAll(async () => {
    unlock = await lockOutbox();
    t = await createTestApp({ SCHEDULER_ENABLED: false, SMTP_HOST: 'mail.example.invalid', SMTP_PORT: 2525, SMTP_SECURITY: 'starttls', MAIL_FROM: 'git@example.invalid' });
    // Free-space floor above any real disk: Git writes refused as storage_full.
    full = await createTestApp({ SCHEDULER_ENABLED: false, SMTP_HOST: undefined, MAIL_FROM: undefined, GIT_MIN_FREE_BYTES: Number.MAX_SAFE_INTEGER });
    migrator = migratorClient();
    [admin, auditor, user] = await Promise.all([createUser(t, { role: 'ADMIN' }), createUser(t, { role: 'AUDITOR' }), createUser(t)]);
    for (const [k, u] of [['admin', admin], ['auditor', auditor], ['user', user]] as const) s[k] = as(t, await activeSession(t, u));
  }, OUTBOX_LOCK_WAIT_MS);

  afterAll(async () => {
    await migrator.$disconnect();
    await t.close();
    await full.close();
    unlock();
  });

  it('ADMIN and AUDITOR see the overview; USER 403, anonymous 401', async () => {
    await status(s.admin);
    await status(s.auditor);
    await s.user!.get('/api/v1/admin/system').expect(403);
    await s.user!.get('/api/v1/admin/projects').expect(403);
    await request(t.http).get('/api/v1/admin/system').expect(401);
  });

  it('counts follow the data', async () => {
    const suspended = await createUser(t, { status: 'SUSPENDED' });
    const slug = `ozet-${randomBytes(3).toString('hex')}`;
    await s.admin!.post('/api/v1/projects', { slug, name: `Özet ${slug}` }).expect(201);
    await s.admin!.post(`/api/v1/repos/${slug}`, { slug: 'r1', initReadme: true }).expect(201);
    await s.admin!.post(`/api/v1/repos/${slug}`, { slug: 'r2' }).expect(201);
    await s.admin!.delete(`/api/v1/repos/${slug}/r2`).expect(204);
    // Other test files change the shared database at the same time (they also
    // delete repositories), so "before + 1" is not a bound. Compare with the
    // database instead: counted before and after the request, unchanged = the
    // value the API must report. Our own rows are part of that count.
    const truth = async () => {
      const [suspended, projects, active, trash] = await Promise.all([
        migrator.user.count({ where: { status: 'SUSPENDED' } }),
        migrator.project.count({ where: { deletedAt: null } }),
        migrator.repository.count({ where: { deletedAt: null } }),
        migrator.repository.count({ where: { deletedAt: { not: null } } }),
      ]);
      return { suspended, projects, active, trash };
    };
    let after: SystemStatus | undefined;
    let db: Awaited<ReturnType<typeof truth>> | undefined;
    for (let i = 0; i < 20 && !after; i++) {
      const a = await truth();
      const st = await status();
      const b = await truth();
      if (JSON.stringify(a) === JSON.stringify(b)) [after, db] = [st, a];
    }
    if (!after || !db) throw new Error('the shared database never stood still for one request');
    expect({ suspended: after.counts.users.suspended, projects: after.counts.projects, active: after.counts.repositories.active, trash: after.counts.repositories.trash }).toEqual(db);
    const mine = await migrator.repository.findMany({ where: { namespace: { path: slug } }, select: { slug: true, deletedAt: true }, orderBy: { slug: 'asc' } });
    expect(mine.map((r) => [r.slug, r.deletedAt !== null])).toEqual([['r1', false], ['r2', true]]);
    expect((await migrator.user.findUniqueOrThrow({ where: { id: suspended.id } })).status).toBe('SUSPENDED');
    expect(after.database.sizeBytes).toBeGreaterThan(0);
    expect(after.version.app).toMatch(/^\d+\.\d+\.\d+/);
    expect(after.version.git).toMatch(/^2\.\d+\.\d+$/);
    expect(after.version.node).toBe(process.versions.node);
  });

  it('disk: percentage, threshold level, write freeze and storage_full', async () => {
    const st = await status();
    expect(st.storage.totalBytes).toBeGreaterThan(0);
    expect(st.storage.usedPercent).toBeGreaterThanOrEqual(0);
    expect(st.storage.usedPercent).toBeLessThanOrEqual(100);
    expect(st.storage.pagesBytes).toBeGreaterThanOrEqual(0); // ADR-066
    expect(st.storage.level).toBe(storageLevel(st.storage.usedPercent));
    expect(st.storage.writeBlock).toBeNull();
    writeFileSync(join(t.gitRoot, 'write-freeze'), 'test\n');
    try {
      expect((await status()).storage.writeBlock).toBe('write_freeze');
    } finally {
      rmSync(join(t.gitRoot, 'write-freeze'));
    }
    const fa = as(full, await activeSession(full, await createUser(full, { role: 'AUDITOR' })));
    expect(SystemStatusSchema.parse((await fa.get('/api/v1/admin/system').expect(200)).body).storage.writeBlock).toBe('storage_full');
  });

  it('e-mail: SMTP summary without credentials, 24 h counts; off when not configured', async () => {
    const before = await status();
    const res = await s.admin!.get('/api/v1/admin/system').expect(200);
    expect(JSON.stringify(res.body)).not.toMatch(/password|secret/i);
    expect(before.email).toMatchObject({ enabled: true, smtp: { host: 'mail.example.invalid', port: 2525, security: 'starttls' } });
    await s.admin!.post('/api/v1/admin/system/test-email').expect(202);
    try {
      const after = await status();
      expect(after.email.last24h.pending).toBeGreaterThanOrEqual(before.email.last24h.pending + 1);
      expect(after.email.backlog).toBeGreaterThanOrEqual(before.email.backlog + 1);
    } finally {
      // This app never sends it; left PENDING, another file's sender would pick it up.
      await migrator.emailOutbox.deleteMany({ where: { recipientId: admin.id } });
    }
    const fa = as(full, await activeSession(full, await createUser(full, { role: 'ADMIN' })));
    expect(SystemStatusSchema.parse((await fa.get('/api/v1/admin/system').expect(200)).body).email).toMatchObject({ enabled: false, smtp: null });
  });

  it('maintenance: the latest run of each kind and the audit seal', async () => {
    const future = new Date(Date.now() + 86_400_000);
    const run = await migrator.maintenanceRun.create({ data: { kind: 'backup', status: 'SUCCEEDED', startedAt: future, finishedAt: future, summary: { dir: 'test' } } });
    try {
      const st = await status(s.auditor);
      expect(st.maintenance.lastBackup).toMatchObject({ id: run.id, status: 'SUCCEEDED', summary: { dir: 'test' } });
      expect(st.maintenance.unsealed).toBeGreaterThanOrEqual(0);
    } finally {
      await migrator.maintenanceRun.delete({ where: { id: run.id } });
    }
  });

  it('projects: search, counts, paging, validation', async () => {
    const slug = `liste-${randomBytes(3).toString('hex')}`;
    await s.admin!.post('/api/v1/projects', { slug, name: `Liste Projesi ${slug}`, description: 'açıklama' }).expect(201);
    await s.admin!.post(`/api/v1/repos/${slug}`, { slug: 'a' }).expect(201);
    await s.admin!.post(`/api/v1/projects/${slug}/members`, { username: user.username, role: 'DEVELOPER' }).expect(201);
    for (const q of [slug, `LİSTE PROJESİ ${slug}`.toLocaleLowerCase('tr'), slug.toUpperCase()]) {
      const list = AdminProjectListSchema.parse((await s.auditor!.get(`/api/v1/admin/projects?q=${encodeURIComponent(q)}`).expect(200)).body);
      expect(list.items.map((p) => p.path)).toContain(slug);
    }
    const [p] = AdminProjectListSchema.parse((await s.admin!.get(`/api/v1/admin/projects?q=${slug}`).expect(200)).body).items;
    expect(p).toMatchObject({ name: `Liste Projesi ${slug}`, path: slug, description: 'açıklama', members: 2, repositories: 1 });
    const page = AdminProjectListSchema.parse((await s.admin!.get('/api/v1/admin/projects?page=10000').expect(200)).body);
    expect(page).toMatchObject({ items: [], page: 10000, pageSize: 50 });
    await s.admin!.get(`/api/v1/admin/projects?q=${'x'.repeat(101)}`).expect(400);
    await s.admin!.get('/api/v1/admin/projects?page=0').expect(400);
    await s.admin!.get('/api/v1/admin/projects?sort=name').expect(400);
  });
});
