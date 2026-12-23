import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { RepositorySchema } from '@tayyar/shared';
import type { PrismaClient, User } from '../src/generated/prisma/client.js';
import { GitRunner } from '../src/modules/git/git-runner.js';
import { RepoStorage } from '../src/modules/git/repo-storage.js';
import type { BackupConfig } from '../src/modules/maintenance/backup-config.js';
import { backupKeys, DecryptStream, HashStream, verifyManifest } from '../src/modules/maintenance/backup-crypto.js';
import { applyRetention, runBackup, type BackupManifest } from '../src/modules/maintenance/backup.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';
import { migratorClient } from './helpers/db.js';
import { pgToolCommand } from './helpers/pg-docker.js';

/** ADR-050 §2–5: freeze, pg_dump, bundles, encryption, signed manifest, retention. */
describe('Backup (e2e)', () => {
  let t: TestApp;
  let migrator: PrismaClient;
  let owner: User;
  let backupRoot: string;
  let backup: BackupConfig;
  const log: string[] = [];

  const deps = (over: Partial<BackupConfig> = {}) => ({
    backup: { ...backup, ...over },
    prisma: migrator,
    runner: t.app.get(GitRunner),
    storage: t.app.get(RepoStorage),
    log: (line: string) => log.push(line),
  });

  const decrypt = async (file: string, label: string): Promise<Buffer> => {
    const out: Buffer[] = [];
    const sink = new HashStream();
    sink.on('data', (c: Buffer) => out.push(c));
    await pipeline(createReadStream(file), new DecryptStream(backupKeys(backup.key).enc, label), sink);
    return Buffer.concat(out);
  };

  beforeAll(async () => {
    t = await createTestApp({ SCHEDULER_ENABLED: false });
    migrator = migratorClient();
    backupRoot = mkdtempSync(join(tmpdir(), 'tayyar-backup-'));
    backup = Object.freeze({
      dir: join(backupRoot, 'backups'),
      databaseUrl: process.env.MIGRATION_DATABASE_URL!,
      key: randomBytes(32),
      retentionDays: 90,
      freezeGraceSeconds: 1,
      pgDump: pgToolCommand('pg_dump'),
      pgRestore: pgToolCommand('pg_restore'),
    });
    owner = await createUser(t);
    await t.prisma.namespace.create({ data: { path: owner.username, kind: 'USER', userId: owner.id } });
  });

  afterAll(async () => {
    await migrator.$disconnect();
    await t.close();
    rmSync(backupRoot, { recursive: true, force: true });
  });

  it('writes an encrypted, signed backup of the database and every repository', async () => {
    const s = as(t, await activeSession(t, owner));
    const full = RepositorySchema.parse((await s.post(`/api/v1/repos/${owner.username}`, { slug: 'dolu', initReadme: true }).expect(201)).body);
    const empty = RepositorySchema.parse((await s.post(`/api/v1/repos/${owner.username}`, { slug: 'bos' }).expect(201)).body);
    const gone = RepositorySchema.parse((await s.post(`/api/v1/repos/${owner.username}`, { slug: 'silinen', initReadme: true }).expect(201)).body);
    await s.delete(`/api/v1/repos/${owner.username}/silinen`).expect(204);

    // While the backup holds the freeze, web writes get 503.
    const running = runBackup(deps());
    const freeze = join(t.gitRoot, 'write-freeze');
    for (let i = 0; i < 100 && !existsSync(freeze); i++) await new Promise((r) => setTimeout(r, 20));
    expect(existsSync(freeze)).toBe(true);
    expect((await s.post(`/api/v1/repos/${owner.username}/dolu/branches`, { name: 'donmus', from: 'main' }).expect(503)).body.message).toBe('write_freeze');
    const { dir, manifest } = await running;
    expect(existsSync(freeze)).toBe(false);

    const text = readFileSync(join(dir, 'manifest.json'), 'utf8');
    expect(verifyManifest<BackupManifest>(text, backupKeys(backup.key).mac)).toEqual(manifest);
    expect(manifest).toMatchObject({ format: 'tayyar-backup', version: 1 });
    expect(manifest.schema.lastMigration).toMatch(/^\d{14}_/);
    expect(manifest.freeze.seconds).toBeGreaterThanOrEqual(1);

    const db = await decrypt(join(dir, 'db.dump.enc'), 'db');
    expect(db.subarray(0, 5).toString()).toBe('PGDMP'); // pg_dump custom format
    expect(manifest.database.plainBytes).toBe(db.length);
    expect(readFileSync(join(dir, 'db.dump.enc')).includes(Buffer.from(owner.username))).toBe(false);
    // ADR-068 §11: the code search index is rebuilt from Git, its rows are not in the dump (the tables are)
    const [tool = '', ...toolArgs] = pgToolCommand('pg_restore');
    const toc = spawnSync(tool, [...toolArgs, '--list'], { input: db, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).stdout;
    expect(toc).toMatch(/TABLE public "?code_search_files"?/);
    expect(toc).not.toMatch(/TABLE DATA public "?code_search_(files|repos)"?/);
    expect(toc).toMatch(/TABLE DATA public "?users"?/);

    const entry = (id: string) => manifest.repositories.find((r) => r.id === id)!;
    expect(entry(full.id)).toMatchObject({ fullName: `${owner.username}/dolu`, location: 'active', refs: 1 });
    expect(entry(empty.id)).toMatchObject({ location: 'active', refs: 0 });
    expect(entry(empty.id).bundle).toBeUndefined();
    expect(entry(gone.id)).toMatchObject({ location: 'trash', refs: 1 });

    // The bundle is a real git bundle with the repository's refs.
    const bundle = await decrypt(join(dir, entry(full.id).bundle!.file), entry(full.id).bundle!.file);
    const plainFile = join(backupRoot, 'check.bundle');
    writeFileSync(plainFile, bundle);
    const heads = spawnSync('git', ['bundle', 'list-heads', plainFile], { encoding: 'utf8' });
    expect(heads.stdout).toMatch(/refs\/heads\/main/);
    expect(readdirSync(join(t.gitRoot, 'tmp')).filter((f) => f.startsWith('backup-'))).toEqual([]); // no plain bundles left

    const run = await migrator.maintenanceRun.findFirstOrThrow({ where: { kind: 'backup', summary: { path: ['dir'], equals: dir.split('/').at(-1) } } });
    expect(run).toMatchObject({ status: 'SUCCEEDED', summary: expect.objectContaining({ dir: dir.split('/').at(-1) }) });
    // The shared test database also holds repositories of other test files whose storage is gone: reported, not fatal.
    expect((run.summary as { missing: string[] }).missing).not.toContain(full.id);
  }, 60_000); // pg_dump of the shared test database: slower next to the other files

  it('lifts the freeze and removes the partial directory when pg_dump fails', async () => {
    const before = existsSync(backup.dir) ? readdirSync(backup.dir) : [];
    const t0 = new Date();
    await expect(runBackup(deps({ pgDump: ['/usr/bin/false'], freezeGraceSeconds: 0 }))).rejects.toThrow(/pg_dump failed/);
    expect(existsSync(join(t.gitRoot, 'write-freeze'))).toBe(false);
    expect(readdirSync(backup.dir)).toEqual(before);
    // Other test files back up too (same database): only this file's failing run is FAILED.
    const run = await migrator.maintenanceRun.findFirstOrThrow({ where: { kind: 'backup', status: 'FAILED', startedAt: { gte: t0 } }, orderBy: { startedAt: 'desc' } });
    expect((run.summary as { error: string }).error).toMatch(/pg_dump failed/);
  });

  it('refuses to start over a freeze it did not create, and leaves that freeze alone', async () => {
    const freeze = join(t.gitRoot, 'write-freeze');
    writeFileSync(freeze, 'operator\n');
    try {
      await expect(runBackup(deps({ freezeGraceSeconds: 0 }))).rejects.toThrow(/already in place/);
      expect(readFileSync(freeze, 'utf8')).toBe('operator\n');
    } finally {
      rmSync(freeze, { force: true });
    }
  });

  it('retention removes only old backup directories that have a manifest', async () => {
    const old = '2020-01-01T00-00-00-000Z';
    const oldNoManifest = '2020-01-02T00-00-00-000Z';
    const recent = new Date(Date.now() - 10 * 86_400_000).toISOString().replace(/[:.]/g, '-');
    for (const d of [old, oldNoManifest, recent, 'not-a-backup']) mkdirSync(join(backup.dir, d), { recursive: true });
    for (const d of [old, recent, 'not-a-backup']) writeFileSync(join(backup.dir, d, 'manifest.json'), '{}');
    const removed = await applyRetention(backup, 'none', () => undefined);
    expect(removed).toEqual([old]);
    expect(existsSync(join(backup.dir, oldNoManifest))).toBe(true);
    expect(existsSync(join(backup.dir, recent))).toBe(true);
    expect(existsSync(join(backup.dir, 'not-a-backup'))).toBe(true);
  });
});
