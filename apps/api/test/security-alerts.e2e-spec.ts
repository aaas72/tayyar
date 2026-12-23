import { createServer, type IncomingMessage, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { AdvisoryStatusSchema, RepositorySchema, SecurityAlertListSchema, SecurityAlertSchema, SecuritySummarySchema, WebCommitResponseSchema, type SecurityAlertList } from '@tayyar/shared';
import type { User } from '../src/generated/prisma/client.js';
import { AdvisorySyncService } from '../src/modules/security-alerts/advisory-sync.service.js';
import { DependencyScanJobs } from '../src/modules/security-alerts/dependency-scan.jobs.js';
import { buildZip } from '../src/modules/security-alerts/zip-test-writer.js';
import { activeSession, as, cookie, createTestApp, createUser, ORIGIN, type TestApp } from './helpers/app.js';

type Session = ReturnType<typeof as>;

/** Unique per run: the test database is shared by every e2e file. */
const tag = Date.now().toString(36);
const LODASH = `e2e-lodash-${tag}`;
const MINIMIST = `e2e-minimist-${tag}`;
const DJANGO = `E2e_Django-${tag}`;

const osv = (id: string, name: string, ecosystem: string, events: object[], extra: object = {}) =>
  JSON.stringify({ id, modified: '2026-01-01T00:00:00Z', summary: `${name} açığı`, affected: [{ package: { ecosystem, name }, ranges: [{ type: 'ECOSYSTEM', events }] }], ...extra });

const NPM_V1 = [
  { name: `GHSA-crit-${tag}.json`, data: osv(`GHSA-crit-${tag}`, LODASH, 'npm', [{ introduced: '0' }, { fixed: '4.17.21' }], { aliases: [`CVE-2026-${tag}`], database_specific: { severity: 'CRITICAL' } }) },
  { name: `GHSA-old-${tag}.json`, data: osv(`GHSA-old-${tag}`, LODASH, 'npm', [{ introduced: '0' }, { fixed: '4.17.12' }], { database_specific: { severity: 'HIGH' } }) },
  { name: `GHSA-gone-${tag}.json`, data: osv(`GHSA-gone-${tag}`, LODASH, 'npm', [{ introduced: '0' }], { withdrawn: '2026-01-02T00:00:00Z' }) },
  { name: 'README.txt', data: 'not json' },
];
const MINIMIST_MOD = { name: `GHSA-mod-${tag}.json`, data: osv(`GHSA-mod-${tag}`, MINIMIST, 'npm', [{ introduced: '1.0.0' }, { fixed: '1.2.6' }], { severity: [{ type: 'CVSS_V3', score: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:L/I:N/A:N' }] }) };
const PYPI = [{ name: `PYSEC-${tag}.json`, data: osv(`PYSEC-${tag}`, DJANGO, 'PyPI', [{ introduced: '3.0' }, { fixed: '3.2.25' }], { database_specific: { severity: 'HIGH' } }) }];

const lock = (versions: Record<string, string>) =>
  JSON.stringify({ name: 'site', lockfileVersion: 3, packages: { '': { name: 'site' }, ...Object.fromEntries(Object.entries(versions).map(([n, v]) => [`node_modules/${n}`, { version: v }])) } });

/**
 * Dependency alerts (PHASE_22 plan P22-04 – P22-07; ADR-074; criteria
 * V1–V8): OSV archives uploaded and downloaded, lock files written through
 * web commits, the scan queue run by hand, alerts read and managed through
 * the HTTP API by different roles.
 */
describe('dependency security alerts (e2e)', { timeout: 60_000 }, () => {
  let t: TestApp;
  let jobs: DependencyScanJobs;
  let sync: AdvisorySyncService;
  let owner: User;
  let developer: User;
  let o: Session;
  let dev: Session;
  let rep: Session;
  let stranger: Session;
  let admin: Session;
  let adminRaw: { token: string; csrf: string };
  let auditor: Session;
  let repo: string;
  let repoId: string;
  let head: string | null = null;

  /** OSV server for the online download: what it was asked, and what it answers. */
  let osvServer: HttpServer;
  const asked: Array<{ method: string; url: string; headers: IncomingMessage['headers'] }> = [];
  let served = buildZip(NPM_V1);

  const commit = async (files: Record<string, string>) => {
    const changes = Object.entries(files).map(([path, content]) => ({ op: 'put', path, encoding: 'utf8', content }));
    const res = await o.post(`/api/v1/repos/${repo}/commits`, { branch: 'main', baseOid: head, message: 'e2e', changes, target: { kind: 'direct' } });
    if (res.status !== 201) throw new Error(`commit ${res.status}: ${JSON.stringify(res.body)}`);
    head = WebCommitResponseSchema.parse(res.body).commit;
  };
  const scan = async () => {
    const end = Date.now() + 20_000;
    while (Date.now() < end) {
      await jobs.scanNow(10_000);
      const waiting = await t.prisma.dependencyScanRepo.count({ where: { repositoryId: repoId, state: { in: ['QUEUED', 'RUNNING'] } } });
      if (waiting === 0) return;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error('scan did not settle');
  };
  const upload = (ecosystem: string, body: Buffer, type = 'application/zip') =>
    request(t.http).post(`/api/v1/admin/security/advisories/${ecosystem}/upload`).set('Cookie', cookie(adminRaw.token)).set('Origin', ORIGIN).set('X-CSRF-Token', adminRaw.csrf).set('Content-Type', type).send(body);
  const list = async (s: Session, query = ''): Promise<SecurityAlertList> => SecurityAlertListSchema.parse((await s.get(`/api/v1/repos/${repo}/security/alerts${query}`).expect(200)).body);
  const securityNotifications = (userId: string) => t.prisma.notification.findMany({ where: { userId, type: 'repository.security_alert', repositoryId: repoId }, orderBy: { createdAt: 'asc' } });

  beforeAll(async () => {
    osvServer = createServer((req, res) => {
      asked.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers });
      const etag = `"v-${served.length}"`;
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304).end();
        return;
      }
      if (req.url === '/npm/all.zip') res.writeHead(200, { 'content-type': 'application/zip', etag }).end(served);
      else res.writeHead(404).end();
    });
    await new Promise<void>((r) => osvServer.listen(0, '127.0.0.1', r));
    const osvUrl = `http://127.0.0.1:${(osvServer.address() as AddressInfo).port}`;

    t = await createTestApp({ SCHEDULER_ENABLED: false, DEPENDENCY_SCAN_ENABLED: true, ADVISORY_SYNC_ENABLED: true, ADVISORY_SOURCE_URL: osvUrl });
    jobs = t.app.get(DependencyScanJobs);
    sync = t.app.get(AdvisorySyncService);

    owner = await createUser(t);
    developer = await createUser(t);
    const reporter = await createUser(t);
    await t.prisma.namespace.create({ data: { path: owner.username, kind: 'USER', userId: owner.id } });
    o = as(t, await activeSession(t, owner));
    dev = as(t, await activeSession(t, developer));
    rep = as(t, await activeSession(t, reporter));
    stranger = as(t, await activeSession(t, await createUser(t)));
    adminRaw = await activeSession(t, await createUser(t, { role: 'ADMIN' }));
    admin = as(t, adminRaw);
    auditor = as(t, await activeSession(t, await createUser(t, { role: 'AUDITOR' })));

    repo = `${owner.username}/site`;
    repoId = RepositorySchema.parse((await o.post(`/api/v1/repos/${owner.username}`, { slug: 'site' }).expect(201)).body).id;
    await o.post(`/api/v1/repos/${repo}/collaborators`, { username: developer.username, role: 'DEVELOPER' }).expect(201);
    await o.post(`/api/v1/repos/${repo}/collaborators`, { username: reporter.username, role: 'REPORTER' }).expect(201);
  });

  afterAll(async () => {
    await sync.settled();
    await t.close();
    await new Promise((r) => osvServer.close(r));
  });

  it('V1: ADMIN uploads an OSV archive; it replaces the ecosystem data in the background', async () => {
    await dev.post('/api/v1/admin/security/advisories/sync').expect(403);
    await auditor.get('/api/v1/admin/security/advisories').expect(403);
    await upload('npm', Buffer.from('x'), 'text/plain').expect(415);

    const res = await upload('npm', buildZip(NPM_V1)).expect(202);
    expect(AdvisoryStatusSchema.parse(res.body).online).toBe(true);
    await sync.settled();
    const status = AdvisoryStatusSchema.parse((await admin.get('/api/v1/admin/security/advisories').expect(200)).body);
    const npm = status.sources.find((s) => s.ecosystem === 'npm')!;
    // the withdrawn record and the non-JSON file are left out
    expect(npm).toMatchObject({ source: 'upload', advisoryCount: 2, lastError: null, stale: false, importedBy: expect.any(String) });
    expect(status.busy).toBe(false);
    expect(await t.prisma.securityAdvisory.count({ where: { ecosystem: 'npm', id: `GHSA-gone-${tag}` } })).toBe(0);

    const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'security_advisories.imported' }, orderBy: { occurredAt: 'desc' } });
    expect(audit.metadata).toMatchObject({ ecosystem: 'npm', source: 'upload', advisories: 2 });
  });

  it('V2: a broken archive, or one of another ecosystem, is refused and the old data stays', async () => {
    await upload('npm', Buffer.from('PK\u0003\u0004 bu bir zip değil')).expect(202);
    await sync.settled();
    let npm = AdvisoryStatusSchema.parse((await admin.get('/api/v1/admin/security/advisories').expect(200)).body).sources.find((s) => s.ecosystem === 'npm')!;
    expect(npm.lastError).toBe('advisory_zip_not_zip');
    expect(npm.advisoryCount).toBe(2);
    expect(await t.prisma.securityAdvisory.count({ where: { ecosystem: 'npm', id: { endsWith: tag } } })).toBe(2);

    // an npm archive given as PyPI: nothing for PyPI in it
    await upload('PyPI', buildZip(NPM_V1)).expect(202);
    await sync.settled();
    // a code with its values (ADR-084); the web words it
    const raw = (await admin.get('/api/v1/admin/security/advisories').expect(200)).body as { sources: { ecosystem: string; lastErrorParams: unknown }[] };
    const pypi = AdvisoryStatusSchema.parse(raw).sources.find((s) => s.ecosystem === 'PyPI')!;
    expect(pypi.lastError).toBe('advisory_no_records');
    expect(raw.sources.find((s) => s.ecosystem === 'PyPI')?.lastErrorParams).toEqual({ ecosystem: 'PyPI' });

    await upload('PyPI', buildZip(PYPI)).expect(202);
    await sync.settled();
    npm = AdvisoryStatusSchema.parse((await admin.get('/api/v1/admin/security/advisories').expect(200)).body).sources.find((s) => s.ecosystem === 'npm')!;
    expect(npm.lastError).toBe('advisory_zip_not_zip');
  });

  it('V3–V4: a push to the default branch scans the lock files; affected packages open alerts', async () => {
    expect(await list(o)).toMatchObject({ scan: null, items: [] });
    await commit({
      'package-lock.json': lock({ [LODASH]: '4.17.15', [MINIMIST]: '1.2.0' }),
      'web/requirements.txt': `${DJANGO.toLowerCase().replace('_', '-')}==3.2.0\nrequests>=2\n`,
      'node_modules/x/package-lock.json': lock({ [LODASH]: '1.0.0' }),
      'broken/yarn.lock': '\u0000\u0001',
    });
    await scan();

    const r = await list(o);
    expect(r.scan).toMatchObject({ state: 'ready', commit: head, error: null });
    expect(r.scan!.manifests.map((m) => m.path).sort()).toEqual(['broken/yarn.lock', 'package-lock.json', 'web/requirements.txt']);
    expect(r.items.map((a) => [a.severity, a.packageName, a.versions, a.fixedVersion, a.manifestPath])).toEqual([
      ['critical', LODASH, ['4.17.15'], '4.17.21', 'package-lock.json'],
      ['high', DJANGO.toLowerCase().replace('_', '-'), ['3.2.0'], '3.2.25', 'web/requirements.txt'],
    ]);
    expect(r.items[0]!.advisory).toMatchObject({ id: `GHSA-crit-${tag}`, aliases: [`CVE-2026-${tag}`], summary: `${LODASH} açığı`, malicious: false });
    expect(r.counts).toEqual({ open: 2, fixed: 0, dismissed: 0 });
    expect(r.severities).toMatchObject({ critical: 1, high: 1 });
    expect(r.viewer.canManage).toBe(true);
    expect(RepositorySchema.parse((await o.get(`/api/v1/repos/${repo}`).expect(200)).body).openSecurityAlerts).toBe(2);
  });

  it('V5: one notification per scan, to maintainers and the owner only', async () => {
    const mine = await securityNotifications(owner.id);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.payload).toMatchObject({ number: 2 });
    expect(await securityNotifications(developer.id)).toHaveLength(0);
    const listed = (await o.get('/api/v1/notifications?filter=all').expect(200)).body as { items: Array<{ type: string; subject: { kind: string; number: number } }> };
    expect(listed.items.find((n) => n.type === 'repository.security_alert')?.subject).toMatchObject({ kind: 'security', number: 2 });
    // the same alerts again: no new notification
    await t.prisma.dependencyScanRepo.update({ where: { repositoryId: repoId }, data: { state: 'QUEUED' } });
    await scan();
    expect(await securityNotifications(owner.id)).toHaveLength(1);
  });

  it('V6: reading needs repository.read; managing needs security_alert.manage', async () => {
    await stranger.get(`/api/v1/repos/${repo}/security/alerts`).expect(404);
    expect((await list(rep)).viewer.canManage).toBe(false);
    expect((await list(dev)).viewer.canManage).toBe(false);
    const id = (await list(o)).items[0]!.id;
    await dev.post(`/api/v1/repos/${repo}/security/alerts/${id}/dismiss`, { dismissedReason: 'not_used' }).expect(403);
    await o.post(`/api/v1/repos/${repo}/security/alerts/${id}/dismiss`, { dismissedReason: 'because' }).expect(400);
    await o.post(`/api/v1/repos/${repo}/security/alerts/${id}/dismiss`, { dismissedReason: 'not_used', note: 'x'.repeat(501) }).expect(400);
    await o.get(`/api/v1/repos/${repo}/security/alerts?state=nope`).expect(400);
    // ADMIN and AUDITOR read every repository
    await list(admin);
    await list(auditor);
  });

  it('V7: dismiss with a reason, reopen; audited without the note', async () => {
    const id = (await list(o)).items[0]!.id;
    const dismissed = SecurityAlertSchema.parse((await o.post(`/api/v1/repos/${repo}/security/alerts/${id}/dismiss`, { dismissedReason: 'risk_accepted', note: 'iç ağda, <b>dışarı açık değil</b>' }).expect(201)).body);
    expect(dismissed).toMatchObject({ state: 'dismissed', dismissed: { reason: 'risk_accepted', note: 'iç ağda, <b>dışarı açık değil</b>', by: owner.username } });
    await o.post(`/api/v1/repos/${repo}/security/alerts/${id}/dismiss`, { dismissedReason: 'not_used' }).expect(409);
    expect((await list(o, '?state=dismissed')).items.map((a) => a.id)).toEqual([id]);
    expect((await list(o)).counts).toEqual({ open: 1, fixed: 0, dismissed: 1 });

    // a rescan keeps it dismissed
    await t.prisma.dependencyScanRepo.update({ where: { repositoryId: repoId }, data: { state: 'QUEUED' } });
    await scan();
    expect((await list(o)).counts.dismissed).toBe(1);

    const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'security_alert.dismissed', targetId: id } });
    expect(audit.metadata).toEqual({ repository: repo, advisory: `GHSA-crit-${tag}`, package: LODASH, reason: 'risk_accepted' });

    expect(SecurityAlertSchema.parse((await o.post(`/api/v1/repos/${repo}/security/alerts/${id}/reopen`).expect(201)).body)).toMatchObject({ state: 'open', dismissed: null });
    await o.post(`/api/v1/repos/${repo}/security/alerts/${id}/reopen`).expect(409);
    expect(await t.prisma.auditLog.count({ where: { action: 'security_alert.reopened', targetId: id } })).toBe(1);
  });

  it('V4: an update fixes the alert; going back opens it again and tells again', async () => {
    await commit({ 'package-lock.json': lock({ [LODASH]: '4.17.21', [MINIMIST]: '1.2.0' }) });
    await scan();
    const fixed = await list(o, '?state=fixed');
    expect(fixed.items.map((a) => a.packageName)).toEqual([LODASH]);
    expect(fixed.items[0]!.fixedAt).not.toBeNull();

    await commit({ 'package-lock.json': lock({ [LODASH]: '4.17.15', [MINIMIST]: '1.2.0' }) });
    await scan();
    expect((await list(o)).items.map((a) => a.packageName)).toContain(LODASH);
    expect(await securityNotifications(owner.id)).toHaveLength(2);
  });

  it('V8: new data matches stored packages again without reading Git; the download is a plain GET with ETag', async () => {
    served = buildZip([...NPM_V1, MINIMIST_MOD]);
    asked.length = 0;
    await admin.post('/api/v1/admin/security/advisories/sync').expect(202);
    await sync.settled();
    // minimist 1.2.0 is now affected (moderate: no notification)
    const r = await list(o, '?severity=moderate');
    expect(r.items.map((a) => [a.packageName, a.fixedVersion])).toEqual([[MINIMIST, '1.2.6']]);
    expect(await securityNotifications(owner.id)).toHaveLength(2);

    const npm = asked.find((a) => a.url === '/npm/all.zip')!;
    expect(npm.method).toBe('GET');
    expect(asked.every((a) => a.method === 'GET' && !a.url.includes('?') && a.headers.cookie === undefined && a.headers.authorization === undefined)).toBe(true);
    const status = (await admin.get('/api/v1/admin/security/advisories').expect(200)).body as { sources: { ecosystem: string }[] };
    AdvisoryStatusSchema.parse(status);
    expect(status.sources.find((s) => s.ecosystem === 'npm')).toMatchObject({ source: 'online', advisoryCount: 3, lastError: null, lastErrorParams: null });
    // PyPI is not served by this server: recorded, the uploaded data stays
    expect(status.sources.find((s) => s.ecosystem === 'PyPI')).toMatchObject({ source: 'upload', lastError: 'advisory_download_http', lastErrorParams: { status: 404 } });

    // unchanged: 304, nothing imported
    asked.length = 0;
    const before = await t.prisma.advisorySource.findUniqueOrThrow({ where: { ecosystem: 'npm' } });
    await admin.post('/api/v1/admin/security/advisories/sync').expect(202);
    await sync.settled();
    expect(asked.find((a) => a.url === '/npm/all.zip')?.headers['if-none-match']).toBe(`"v-${served.length}"`);
    const after = await t.prisma.advisorySource.findUniqueOrThrow({ where: { ecosystem: 'npm' } });
    expect(after.importedAt).toEqual(before.importedAt);
    expect(after.lastAttemptAt!.getTime()).toBeGreaterThan(before.lastAttemptAt!.getTime());
  });

  it('V9: the summary lists open alerts per repository for ADMIN and AUDITOR', async () => {
    await dev.get('/api/v1/admin/security/summary').expect(403);
    const s = SecuritySummarySchema.parse((await auditor.get('/api/v1/admin/security/summary').expect(200)).body);
    expect(s.items.find((i) => i.repository === repo)).toMatchObject({ critical: 1, high: 1, moderate: 1 });
    SecuritySummarySchema.parse((await admin.get('/api/v1/admin/security/summary').expect(200)).body);
  });
});
