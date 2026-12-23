import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import { MaintenanceRunListSchema, PullRequestDetailSchema, RepositorySchema } from '@tayyar/shared';
import { PrismaClient, type User } from '../src/generated/prisma/client.js';
import type { AppConfig } from '../src/core/config/env.js';
import { APP_CONFIG } from '../src/core/config/config.module.js';
import { GitRunner } from '../src/modules/git/git-runner.js';
import { RepoStorage } from '../src/modules/git/repo-storage.js';
import type { BackupConfig } from '../src/modules/maintenance/backup-config.js';
import { AuditService } from '../src/modules/audit/audit.service.js';
import { runBackup } from '../src/modules/maintenance/backup.js';
import { reconcile } from '../src/modules/maintenance/reconcile.js';
import { runRestore } from '../src/modules/maintenance/restore.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';
import { migratorClient } from './helpers/db.js';
import { commitFiles, gitSync } from './helpers/git-fixture.js';
import { dockerBinary, pgContainer, pgToolCommand } from './helpers/pg-docker.js';

/** Superuser SQL in the compose container (local socket): creates and drops the restore target. */
function superSql(db: string, sql: string): void {
  const r = spawnSync(dockerBinary(), ['exec', pgContainer(), 'psql', '-U', process.env.POSTGRES_USER ?? 'tayyar', '-d', db, '-v', 'ON_ERROR_STOP=1', '-q', '-c', sql], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`psql failed: ${r.stderr}`);
}

/** An empty database prepared like infrastructure/docker/postgres/init/01-roles.sql does for the main one. */
function createTargetDatabase(name: string): void {
  superSql('postgres', `CREATE DATABASE "${name}" OWNER tayyar_migrator`);
  superSql(name, `REVOKE ALL ON DATABASE "${name}" FROM PUBLIC; GRANT CONNECT ON DATABASE "${name}" TO tayyar_app; REVOKE CREATE ON SCHEMA public FROM PUBLIC; ALTER SCHEMA public OWNER TO tayyar_migrator; GRANT USAGE ON SCHEMA public TO tayyar_app`);
}

const urlFor = (base: string, db: string) => {
  const u = new URL(base);
  u.pathname = `/${db}`;
  return u.toString();
};

/** ADR-050 §6, §7, §9: backup → restore into a new database and storage → fsck → reconcile. */
describe('Restore and reconcile (e2e)', () => {
  let t: TestApp;
  let migrator: PrismaClient;
  let owner: User;
  let admin: User;
  let root: string;
  let backup: BackupConfig;
  const targets: string[] = [];
  let ns: string;
  const repos: Record<string, string> = {};
  let prNumber: number;

  const target = async () => {
    const name = `tayyar_restore_${randomBytes(4).toString('hex')}`;
    createTargetDatabase(name);
    targets.push(name);
    const url = urlFor(process.env.MIGRATION_DATABASE_URL!, name);
    const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    const config: AppConfig = Object.freeze({ ...t.app.get<AppConfig>(APP_CONFIG), GIT_STORAGE_ROOT: mkdtempSync(join(root, 'storage-')) });
    const runner = new GitRunner(config);
    await runner.onModuleInit();
    const storage = new RepoStorage(config, runner);
    await storage.onModuleInit();
    return { prisma, runner, storage, url, backup: { ...backup, databaseUrl: url }, log: () => undefined };
  };

  const refsOf = (gitDir: string) => gitSync(gitDir, ['for-each-ref', '--format=%(objectname) %(refname)']);

  beforeAll(async () => {
    t = await createTestApp({ SCHEDULER_ENABLED: false });
    migrator = migratorClient();
    root = mkdtempSync(join(tmpdir(), 'tayyar-restore-'));
    backup = Object.freeze({
      dir: join(root, 'backups'),
      databaseUrl: process.env.MIGRATION_DATABASE_URL!,
      key: randomBytes(32),
      retentionDays: 90,
      freezeGraceSeconds: 0,
      pgDump: pgToolCommand('pg_dump'),
      pgRestore: pgToolCommand('pg_restore'),
    });
    owner = await createUser(t);
    admin = await createUser(t, { role: 'ADMIN' });
    ns = owner.username;
    await t.prisma.namespace.create({ data: { path: ns, kind: 'USER', userId: owner.id } });
    const s = as(t, await activeSession(t, owner));
    for (const slug of ['dolu', 'bos', 'silinen']) {
      repos[slug] = RepositorySchema.parse((await s.post(`/api/v1/repos/${ns}`, { slug, initReadme: slug !== 'bos' }).expect(201)).body).id;
    }
    const gitDir = t.app.get(RepoStorage).pathFor(repos.dolu!);
    commitFiles(gitDir, [{ path: 'b.txt', content: 'b\n' }], { branch: 'ozellik', parent: gitSync(gitDir, ['rev-parse', 'refs/heads/main']), message: 'b' });
    prNumber = PullRequestDetailSchema.parse((await s.post(`/api/v1/repos/${ns}/dolu/pulls`, { title: 'Özellik', source: 'ozellik', target: 'main' }).expect(201)).body).number;
    await s.post(`/api/v1/repos/${ns}/dolu/releases`, { tagName: 'v1.0.0', target: 'main', title: 'Birinci' }).expect(201);
    await s.delete(`/api/v1/repos/${ns}/silinen`).expect(204);
  });

  afterAll(async () => {
    await migrator.$disconnect();
    await t.close();
    for (const name of targets) superSql('postgres', `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    rmSync(root, { recursive: true, force: true });
  });

  const deps = () => ({ backup, prisma: migrator, runner: t.app.get(GitRunner), storage: t.app.get(RepoStorage), log: () => undefined });

  it('restores database rows and refs exactly; fsck passes; the restored repositories reconcile clean', async () => {
    const { dir, manifest } = await runBackup(deps());
    const tg = await target();
    try {
      const restoreStart = new Date();
      const result = await runRestore(tg, dir);
      expect(result.fsckFailures).toEqual([]);
      expect(result.skippedMissing).toEqual(manifest.repositories.filter((r) => r.location === 'missing').map((r) => r.id));

      // Rows: the same as at backup time (the source keeps changing: compare what the dump saw).
      const src = t.app.get(RepoStorage);
      const pr = await tg.prisma.pullRequest.findFirstOrThrow({ where: { repositoryId: repos.dolu, number: prNumber } });
      expect(pr).toEqual(await migrator.pullRequest.findFirstOrThrow({ where: { repositoryId: repos.dolu, number: prNumber } }));
      expect(await tg.prisma.user.findUniqueOrThrow({ where: { id: owner.id } })).toEqual(await migrator.user.findUniqueOrThrow({ where: { id: owner.id } }));
      expect((await tg.prisma.repository.findUniqueOrThrow({ where: { id: repos.silinen } })).deletedAt).not.toBeNull();
      // Audit rows: every restored row equals the source row with the same seq. (A time cut-off would
      // be flaky: occurred_at is the transaction start, so a row of a transaction running across the
      // dump can be older than the freeze and still not be in it.)
      // Rows written by the restore itself come after restoreStart.
      const restoredAudit = await tg.prisma.auditLog.findMany({ where: { occurredAt: { lt: restoreStart } }, orderBy: { seq: 'asc' }, select: { seq: true, action: true, occurredAt: true, actorId: true } });
      expect(restoredAudit.length).toBeGreaterThan(0);
      // By range, not "seq IN (…)": the shared test database has more rows than a query may have parameters.
      const range = { gte: restoredAudit[0]!.seq, lte: restoredAudit.at(-1)!.seq };
      const key = (a: { seq: bigint; action: string; occurredAt: Date; actorId: string | null }) => `${a.seq}|${a.action}|${a.occurredAt.toISOString()}|${a.actorId}`;
      const source = new Set((await migrator.auditLog.findMany({ where: { seq: range }, select: { seq: true, action: true, occurredAt: true, actorId: true } })).map(key));
      expect(restoredAudit.map(key).filter((k) => !source.has(k))).toEqual([]);
      expect(await tg.prisma.auditLog.count({ where: { actorId: owner.id, action: 'repository.created' } })).toBe(3);
      // The application role works on the restored database (grants came with the dump).
      const app = new PrismaClient({ adapter: new PrismaPg({ connectionString: urlFor(process.env.DATABASE_URL!, targets.at(-1)!) }) });
      try {
        expect(await app.repository.count({ where: { id: repos.dolu } })).toBe(1);
      } finally {
        await app.$disconnect();
      }

      // Refs: identical; trash stays in trash; the empty repository is a valid empty repository.
      expect(refsOf(tg.storage.pathFor(repos.dolu!))).toBe(refsOf(src.pathFor(repos.dolu!)));
      expect(refsOf(tg.storage.pathFor(repos.dolu!))).toContain(`refs/pull/${prNumber}/head`);
      expect(refsOf(tg.storage.pathFor(repos.dolu!))).toContain('refs/tags/v1.0.0');
      expect(refsOf(tg.storage.trashPathFor(repos.silinen!))).toBe(refsOf(src.trashPathFor(repos.silinen!)));
      expect(refsOf(tg.storage.pathFor(repos.bos!))).toBe('');
      expect(gitSync(tg.storage.pathFor(repos.dolu!), ['config', 'core.hooksPath'])).toBe(join(tg.storage.root, 'hooks'));
      expect(existsSync(join(tg.storage.root, 'write-freeze'))).toBe(false);

      // Reconcile: our repositories are fine; only repositories missing in the backup itself are reported.
      // Other files keep creating repositories in the shared database while the backup runs; the
      // freeze covers only this app's storage, so a row can be in the dump but not in the manifest.
      const inManifest = new Set(manifest.repositories.map((r) => r.id));
      expect(result.reconcile.missingOnDisk.map((m) => m.id).filter((id) => inManifest.has(id)).sort()).toEqual([...result.skippedMissing].sort());
      expect(result.reconcile.strayDirectories).toEqual([]);
      expect(result.reconcile.prHeadMissing.filter((p) => p.repositoryId === repos.dolu)).toEqual([]);
      expect(result.reconcile.releasesWithoutTag.filter((p) => p.repositoryId === repos.dolu)).toEqual([]);
      const runs = await tg.prisma.maintenanceRun.findMany({ where: { kind: { in: ['restore', 'reconcile'] } }, orderBy: { startedAt: 'asc' } });
      // Rows RUNNING in the dump (this backup's own run among them) are closed.
      expect(await tg.prisma.maintenanceRun.count({ where: { status: 'RUNNING', kind: { not: 'reconcile' } } })).toBe(0);
      expect(await tg.prisma.maintenanceRun.findFirstOrThrow({ where: { kind: 'backup', startedAt: new Date(manifest.startedAt) } })).toMatchObject({ status: 'SUCCEEDED', summary: { dir: dir.split('/').at(-1) } });
      expect(runs.slice(-2).map((r) => [r.kind, r.status])).toEqual([
        ['restore', 'SUCCEEDED'],
        ['reconcile', 'SUCCEEDED'],
      ]);

      // A non-empty target is refused before anything is written.
      await expect(runRestore(tg, dir)).rejects.toThrow(/not empty/);
    } finally {
      await tg.prisma.$disconnect();
    }
  }, 60_000); // pg_dump, pg_restore and fsck: ~5 s alone, longer next to the other files

  it('refuses a changed manifest or a changed file before touching the target', async () => {
    const { dir, manifest } = await runBackup(deps());
    const tg = await target();
    try {
      const text = readFileSync(join(dir, 'manifest.json'), 'utf8');
      writeFileSync(join(dir, 'manifest.json'), text.replace('"refs": 1', '"refs": 2'));
      await expect(runRestore(tg, dir)).rejects.toThrow(/signature does not match/);
      writeFileSync(join(dir, 'manifest.json'), text);

      const file = join(dir, manifest.repositories.find((r) => r.id === repos.dolu)!.bundle!.file);
      const bytes = readFileSync(file);
      bytes[bytes.length - 20]! ^= 1;
      writeFileSync(file, bytes);
      await expect(runRestore(tg, dir)).rejects.toThrow(/authentication/);
      await expect(runRestore({ ...tg, backup: { ...tg.backup, key: randomBytes(32) } }, dir)).rejects.toThrow(/signature does not match/);

      // Nothing happened to the target.
      const [tables] = await tg.prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public'`;
      expect(tables!.n).toBe(0);
      expect(existsSync(join(tg.storage.root, 'write-freeze'))).toBe(false);
    } finally {
      await tg.prisma.$disconnect();
    }
  });

  it('reconcile reports and repairs: stray directories, lost PR head, missing tag, missing directory, unfinished push', async () => {
    const storage = t.app.get(RepoStorage);
    const runner = t.app.get(GitRunner);
    const gitDir = storage.pathFor(repos.dolu!);
    const extra = RepositorySchema.parse((await as(t, await activeSession(t, owner)).post(`/api/v1/repos/${ns}`, { slug: 'kayip' }).expect(201)).body).id;
    rmSync(storage.pathFor(extra), { recursive: true });

    const oldStray = randomUUID();
    const newStray = randomUUID();
    for (const id of [oldStray, newStray]) mkdirSync(storage.pathFor(id), { recursive: true });
    // reconcile runs "two days from now" below (for the unfinished push): directory ages count from then.
    const later = new Date(Date.now() + 2 * 86_400_000);
    const old = new Date(later.getTime() - 2 * 3_600_000);
    const fresh = new Date(later.getTime() - 60_000);
    utimesSync(storage.pathFor(oldStray), old, old);
    utimesSync(storage.pathFor(newStray), fresh, fresh);

    const pr = await migrator.pullRequest.findFirstOrThrow({ where: { repositoryId: repos.dolu, number: prNumber } });
    const lost = 'f'.repeat(40);
    await migrator.pullRequest.update({ where: { id: pr.id }, data: { headSha: lost } });
    gitSync(gitDir, ['update-ref', '-d', 'refs/tags/v1.0.0']);

    await new AuditService().record(migrator, { action: 'git.push.attempted', actor: { type: 'USER', id: owner.id, username: owner.username }, repositoryId: repos.dolu!, metadata: { test: true } });
    const attempted = await migrator.auditLog.findFirstOrThrow({ where: { action: 'git.push.attempted', actorId: owner.id }, orderBy: { seq: 'desc' } });

    // Report only (API, weekly job): nothing changes.
    const dry = await reconcile({ prisma: migrator, runner, storage, now: () => later });
    expect(dry.applied).toBe(false);
    expect(dry.strayDirectories).toContainEqual({ path: storage.pathFor(oldStray).slice(storage.root.length + 1), action: 'can_move_to_trash' });
    expect(dry.prHeadRepair).toContainEqual({ repositoryId: repos.dolu, number: prNumber, from: lost, to: pr.headSha, applied: false });
    expect(existsSync(storage.pathFor(oldStray))).toBe(true);
    expect((await migrator.pullRequest.findUniqueOrThrow({ where: { id: pr.id } })).headSha).toBe(lost);

    const report = await reconcile({ prisma: migrator, runner, storage, now: () => later, apply: true });
    expect(report.clean).toBe(false);
    expect(report.missingOnDisk).toContainEqual({ id: extra, fullName: `${ns}/kayip`, location: 'active' });
    const rel = (id: string) => storage.pathFor(id).slice(storage.root.length + 1);
    expect(report.strayDirectories).toContainEqual({ path: rel(oldStray), action: 'moved_to_trash' });
    expect(report.strayDirectories).toContainEqual({ path: rel(newStray), action: 'too_recent' });
    expect(existsSync(storage.trashPathFor(oldStray))).toBe(true);
    expect(existsSync(storage.pathFor(newStray))).toBe(true);
    expect(report.strayDirectories.filter((d) => d.path.includes(oldStray))).toHaveLength(1); // not listed again from trash/
    expect(report.prHeadRepair).toContainEqual({ repositoryId: repos.dolu, number: prNumber, from: lost, to: pr.headSha, applied: true });
    expect((await migrator.pullRequest.findUniqueOrThrow({ where: { id: pr.id } })).headSha).toBe(pr.headSha);
    expect(report.releasesWithoutTag).toContainEqual({ repositoryId: repos.dolu, tagName: 'v1.0.0' });
    expect(report.unfinishedPushes.sample.map((u) => u.seq)).toContain(attempted.seq.toString());

    // The stray directory now sits in trash/ without a row: reported, never deleted.
    const again = await reconcile({ prisma: migrator, runner, storage });
    expect(again.strayDirectories).toContainEqual({ path: `trash/${oldStray}.git`, action: 'reported' });
    expect(again.prHeadRepair.filter((p) => p.repositoryId === repos.dolu)).toEqual([]);
  });

  it('admin API: start a reconcile (ADMIN, one at a time, report only), list runs (ADMIN, AUDITOR); others 403', async () => {
    const a = as(t, await activeSession(t, admin));
    const u = as(t, await activeSession(t, owner));
    const auditor = as(t, await activeSession(t, await createUser(t, { role: 'AUDITOR' })));
    await u.post('/api/v1/admin/reconcile').expect(403);
    await u.get('/api/v1/admin/maintenance-runs').expect(403);
    await auditor.post('/api/v1/admin/reconcile').expect(403);
    MaintenanceRunListSchema.parse((await auditor.get('/api/v1/admin/maintenance-runs').expect(200)).body);

    // Shared database: close reconcile runs an interrupted earlier test run may have left behind.
    await migrator.maintenanceRun.updateMany({ where: { kind: 'reconcile', status: 'RUNNING' }, data: { status: 'FAILED', finishedAt: new Date() } });
    const busy = await migrator.maintenanceRun.create({ data: { kind: 'reconcile', status: 'RUNNING' } });
    expect((await a.post('/api/v1/admin/reconcile').expect(409)).body.message).toBe('reconcile_running');
    await migrator.maintenanceRun.update({ where: { id: busy.id }, data: { startedAt: new Date(Date.now() - 3 * 3_600_000) } });

    const { runId } = (await a.post('/api/v1/admin/reconcile').expect(202)).body as { runId: string };
    expect(await migrator.maintenanceRun.findUniqueOrThrow({ where: { id: busy.id } })).toMatchObject({ status: 'FAILED', summary: { error: 'interrupted' } });
    let run;
    for (let i = 0; i < 200; i++) {
      run = MaintenanceRunListSchema.parse((await a.get('/api/v1/admin/maintenance-runs?kind=reconcile&limit=5').expect(200)).body).items.find((r) => r.id === runId);
      if (run?.status !== 'RUNNING') break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(run).toMatchObject({ kind: 'reconcile', status: 'SUCCEEDED', triggeredBy: admin.username });
    expect(run!.summary).toMatchObject({ applied: false });
    expect(run!.summary).toHaveProperty('clean');
    expect(await migrator.auditLog.count({ where: { action: 'maintenance.reconcile', actorId: admin.id } })).toBe(1);
    await a.get('/api/v1/admin/maintenance-runs?kind=nope').expect(400);
    await a.get('/api/v1/admin/maintenance-runs?limit=500').expect(400);
  });
});
