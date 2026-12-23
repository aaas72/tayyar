import { existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CommitListSchema, MaintenanceRunListSchema, REPO_MAINTENANCE_PATHS, RepositorySchema } from '@tayyar/shared';
import type { User } from '../src/generated/prisma/client.js';
import { RepoStorage } from '../src/modules/git/repo-storage.js';
import { WRITE_FREEZE_FILE } from '../src/modules/git/write-gate.js';
import { AlertsService } from '../src/modules/alerts/alerts.service.js';
import { MaintenanceJobs } from '../src/modules/maintenance/maintenance.jobs.js';
import { MaintenanceService } from '../src/modules/maintenance/maintenance.service.js';
import { parseCountObjects } from '../src/modules/maintenance/repo-maintenance.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';
import { commitFiles, gitSync } from './helpers/git-fixture.js';

/**
 * Scheduled repository maintenance and integrity check (GIT_ENGINE_DESIGN §11,
 * ADR-081) on real repositories. Serial: the runs and the alert it opens are
 * global state that alerts.e2e-spec reads.
 */
describe('Repository maintenance (e2e)', () => {
  let t: TestApp;
  let owner: User;
  let o: ReturnType<typeof as>;
  let adminAs: ReturnType<typeof as>;
  let service: MaintenanceService;

  async function repository(slug: string, commits = 3): Promise<{ id: string; base: string; gitDir: string; head: string }> {
    const repo = RepositorySchema.parse((await o.post(`/api/v1/repos/${owner.username}`, { slug }).expect(201)).body);
    const gitDir = t.app.get(RepoStorage).pathFor(repo.id);
    let head = '';
    for (let i = 0; i < commits; i++) {
      head = commitFiles(gitDir, [{ path: 'a.txt', content: `${slug} ${i}\n` }, { path: `f${i}.txt`, content: 'x'.repeat(2000) }], { branch: 'main', parent: head || undefined, message: `c${i}` });
    }
    return { id: repo.id, base: `/api/v1/repos/${owner.username}/${slug}`, gitDir, head };
  }
  const counts = (gitDir: string) => parseCountObjects(gitSync(gitDir, ['count-objects', '-v']));
  const run = async (kind: 'repo_maintenance' | 'repo_fsck', by: string | null = null) => {
    const { runId, done } = await service.startRepoJob(kind, { type: 'SYSTEM' }, by);
    await done;
    return t.prisma.maintenanceRun.findUniqueOrThrow({ where: { id: runId } });
  };

  beforeAll(async () => {
    t = await createTestApp();
    owner = await createUser(t);
    await t.prisma.namespace.create({ data: { path: owner.username, kind: 'USER', userId: owner.id } });
    o = as(t, await activeSession(t, owner));
    adminAs = as(t, await activeSession(t, await createUser(t, { role: 'ADMIN' })));
    service = t.app.get(MaintenanceService);
  });

  afterAll(async () => {
    await t.close();
  });

  it('packs the loose objects, writes the commit-graph, and leaves the repository as it was', async () => {
    const repo = await repository('paket', 5);
    await repository('bos', 0);
    const before = counts(repo.gitDir);
    expect(before.loose).toBeGreaterThan(10);

    const first = await run('repo_maintenance');
    expect(first.status).toBe('SUCCEEDED');
    // the test database is shared: repositories of other files have no directory here and count as missing
    expect(first.summary).toMatchObject({ maintained: 1, skipped: 1, failed: 0, stoppedForBackup: false });
    const after = counts(repo.gitDir);
    expect(after.loose).toBe(0);
    expect(after.packs).toBeLessThanOrEqual(2);
    expect(existsSync(join(repo.gitDir, 'objects', 'info', 'commit-graph')) || existsSync(join(repo.gitDir, 'objects', 'info', 'commit-graphs'))).toBe(true);
    expect(existsSync(join(repo.gitDir, 'packed-refs'))).toBe(true);
    // nothing changed for readers
    expect(gitSync(repo.gitDir, ['rev-parse', 'refs/heads/main'])).toBe(repo.head);
    const log = CommitListSchema.parse((await o.get(`${repo.base}/commits`).expect(200)).body);
    expect(log.commits.map((c) => c.subject)).toEqual(['c4', 'c3', 'c2', 'c1', 'c0']);
    // no process is left behind (ADR-076)
    expect(readdirSync(repo.gitDir).some((f) => f.endsWith('.lock'))).toBe(false);

    // the second night has nothing to do
    const second = await run('repo_maintenance');
    expect(second.summary).toMatchObject({ maintained: 0, skipped: 2 });
    const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'maintenance.repositories' }, orderBy: { seq: 'desc' } });
    expect(audit.metadata).toEqual({ runId: second.id });
  });

  it('does not start work while a backup holds the write freeze', async () => {
    const repo = await repository('donuk', 2);
    const freeze = join(t.gitRoot, WRITE_FREEZE_FILE);
    writeFileSync(freeze, '');
    try {
      const frozen = await run('repo_maintenance');
      expect(frozen.summary).toMatchObject({ maintained: 0, stoppedForBackup: true });
      expect(counts(repo.gitDir).loose).toBeGreaterThan(0);
    } finally {
      rmSync(freeze);
    }
  });

  it('the integrity check finds a damaged repository and opens an alert; a clean check closes it', async () => {
    const good = await repository('saglam', 2);
    const bad = await repository('bozuk', 2);
    const clean = await run('repo_fsck', owner.id);
    expect(clean.summary).toMatchObject({ corrupt: 0, errors: 0 });
    expect((clean.summary as { checked: number }).checked).toBeGreaterThanOrEqual(2);

    // lose the blob of the newest commit's a.txt
    const blob = gitSync(bad.gitDir, ['rev-parse', `${bad.head}:a.txt`]);
    rmSync(join(bad.gitDir, 'objects', blob.slice(0, 2), blob.slice(2)));
    const damaged = await run('repo_fsck', owner.id);
    expect(damaged.status).toBe('SUCCEEDED');
    expect(damaged.summary).toMatchObject({ corrupt: 1, corruptIds: [bad.id] });
    expect(gitSync(good.gitDir, ['rev-parse', 'refs/heads/main'])).toBe(good.head);

    const alerts = t.app.get(AlertsService);
    await alerts.evaluate();
    const open = await t.prisma.systemAlert.findFirstOrThrow({ where: { kind: 'repo_integrity', resolvedAt: null } });
    expect(open).toMatchObject({ severity: 'critical', details: { corrupt: 1 } });

    // repaired (here: the repository is deleted), the next check is clean and the alert closes
    await t.prisma.repository.update({ where: { id: bad.id }, data: { deletedAt: new Date(), activeSlug: null } });
    expect((await run('repo_fsck', owner.id)).summary).toMatchObject({ corrupt: 0 });
    await alerts.evaluate();
    await expect(t.prisma.systemAlert.count({ where: { kind: 'repo_integrity', resolvedAt: null } })).resolves.toBe(0);
  });

  it('an ADMIN starts both from the panel; others cannot; the runs are listed', async () => {
    await o.post(REPO_MAINTENANCE_PATHS.maintenance).expect(403);
    await o.post(REPO_MAINTENANCE_PATHS.fsck).expect(403);
    const started = await adminAs.post(REPO_MAINTENANCE_PATHS.maintenance).expect(202);
    expect(started.body.runId).toMatch(/^[0-9a-f-]{36}$/);
    await vi.waitFor(async () => {
      const row = await t.prisma.maintenanceRun.findUniqueOrThrow({ where: { id: started.body.runId } });
      expect(row.status).toBe('SUCCEEDED');
    }, 20_000);
    await adminAs.post(REPO_MAINTENANCE_PATHS.fsck).expect(202);
    await vi.waitFor(async () => expect(await t.prisma.maintenanceRun.count({ where: { kind: { in: ['repo_maintenance', 'repo_fsck'] }, status: 'RUNNING' } })).toBe(0), 20_000);
    const list = MaintenanceRunListSchema.parse((await adminAs.get('/api/v1/admin/maintenance-runs?kind=repo_fsck').expect(200)).body);
    expect(list.items[0]).toMatchObject({ kind: 'repo_fsck', status: 'SUCCEEDED' });
    expect(list.items[0]!.triggeredBy).not.toBeNull();
  });

  it('the scheduler starts what is due and nothing twice', async () => {
    const jobs = t.app.get(MaintenanceJobs);
    await t.prisma.maintenanceRun.deleteMany({ where: { kind: { in: ['repo_maintenance', 'repo_fsck'] } } });
    const count = (kind: string) => t.prisma.maintenanceRun.count({ where: { kind } });
    await jobs.repoJobsTick(); // never ran: maintenance first
    expect([await count('repo_maintenance'), await count('repo_fsck')]).toEqual([1, 0]);
    await jobs.repoJobsTick(); // maintenance is fresh: the check's turn
    expect([await count('repo_maintenance'), await count('repo_fsck')]).toEqual([1, 1]);
    await jobs.repoJobsTick(); // both fresh
    expect([await count('repo_maintenance'), await count('repo_fsck')]).toEqual([1, 1]);
    const system = await t.prisma.maintenanceRun.findFirstOrThrow({ where: { kind: 'repo_fsck' } });
    expect(system.triggeredById).toBeNull();
  });
});
