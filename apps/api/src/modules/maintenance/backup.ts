import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, readdir, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { appVersion } from '../../core/version.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import type { GitRunner } from '../git/git-runner.js';
import type { RepoStorage } from '../git/repo-storage.js';
import { WRITE_FREEZE_FILE } from '../git/write-gate.js';
import { libpqEnv, type BackupConfig } from './backup-config.js';
import { backupKeys, EncryptStream, HashStream, signManifest } from './backup-crypto.js';
import { startPgTool } from './pg-tools.js';

export const MANIFEST_FILE = 'manifest.json';
export const DB_FILE = 'db.dump.enc';
/** Backup directory names: the UTC start time, e.g. 2026-12-07T10-15-00-123Z. */
/**
 * Tables whose rows are not backed up: derived from Git, rebuilt after a
 * restore (code search index, ADR-068 §11). The tables themselves are.
 */
export const PG_DUMP_EXCLUDED_DATA = ['public.code_search_files', 'public.code_search_repos'] as const;
export const PG_DUMP_ARGS = ['--format=custom', '--no-password', '--quote-all-identifiers', '--lock-wait-timeout=60s', ...PG_DUMP_EXCLUDED_DATA.map((t) => `--exclude-table-data=${t}`)];

export const BACKUP_DIR_NAME = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/;

export interface FileEntry {
  file: string;
  plainBytes: number;
  plainSha256: string;
  encSha256: string;
}

export interface RepositoryEntry {
  id: string;
  /** "namespace/slug" at backup time */
  fullName: string;
  /** active: repositories/…; trash: soft-deleted (ADR-039); missing: no directory on disk */
  location: 'active' | 'trash' | 'missing';
  refs: number;
  /** absent when the repository has no refs (empty) or is missing */
  bundle?: FileEntry;
}

export interface BackupManifest {
  format: 'tayyar-backup';
  version: 1;
  startedAt: string;
  finishedAt: string;
  app: { version: string };
  schema: { lastMigration: string | null };
  freeze: { startedAt: string; endedAt: string; seconds: number };
  database: FileEntry;
  repositories: RepositoryEntry[];
}

export interface BackupDeps {
  backup: BackupConfig;
  /** connected as the schema owner (BACKUP_DATABASE_URL) */
  prisma: PrismaClient;
  runner: GitRunner;
  storage: RepoStorage;
  log: (line: string) => void;
}

const BUNDLE_TIMEOUT_MS = 60 * 60_000;

/** Streams `from` (a file path or pg_dump's stdout) through encryption into a new file. */
async function encryptTo(source: NodeJS.ReadableStream, target: string, label: string, key: Buffer): Promise<Omit<FileEntry, 'file'>> {
  const plain = new HashStream();
  const enc = new HashStream();
  await pipeline(source, plain, new EncryptStream(key, label), enc, createWriteStream(target, { flags: 'wx', mode: 0o600 }));
  return { plainBytes: plain.bytes, plainSha256: plain.digest(), encSha256: enc.digest() };
}

/**
 * The consistent backup (ADR-050 §2–5): write freeze, pg_dump, one bundle
 * per repository, freeze lifted (also on failure), then encryption,
 * the signed manifest and retention. Recorded in maintenance_runs.
 */
export async function runBackup(deps: BackupDeps, opts: { triggeredById?: string | null } = {}): Promise<{ dir: string; manifest: BackupManifest }> {
  const { backup, prisma, runner, storage, log } = deps;
  const keys = backupKeys(backup.key);
  const startedAt = new Date();
  const name = startedAt.toISOString().replace(/[:.]/g, '-');
  const dir = join(backup.dir, name);
  await mkdir(backup.dir, { recursive: true, mode: 0o700 });
  await mkdir(dir, { mode: 0o700 });
  await mkdir(join(dir, 'repos'), { mode: 0o700 });
  const run = await prisma.maintenanceRun.create({ data: { kind: 'backup', status: 'RUNNING', triggeredById: opts.triggeredById ?? null, startedAt } });
  const plainBundles: { entry: RepositoryEntry; path: string }[] = [];
  try {
    const repos = await prisma.repository.findMany({
      select: { id: true, slug: true, deletedAt: true, namespace: { select: { path: true } } },
      orderBy: { createdAt: 'asc' },
    });
    const [lastMigration] = await prisma.$queryRaw<{ name: string }[]>`
      SELECT migration_name AS name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY finished_at DESC, migration_name DESC LIMIT 1`;

    // 1. Freeze Git writes (ADR-040 §10); never take over someone else's freeze.
    const freezePath = join(storage.root, WRITE_FREEZE_FILE);
    const handle = await open(freezePath, 'wx', 0o600).catch((error: NodeJS.ErrnoException) => {
      throw new Error(error.code === 'EEXIST' ? 'a write freeze is already in place (another backup running?)' : `cannot create the write freeze: ${error.code ?? 'error'}`);
    });
    await handle.writeFile(`${JSON.stringify({ by: 'backup', at: startedAt.toISOString() })}\n`);
    await handle.close();
    const freezeStarted = new Date();
    log(`write freeze on; waiting ${backup.freezeGraceSeconds} s for running writes`);
    let database: FileEntry;
    let freezeEnded: Date;
    try {
      await new Promise((r) => setTimeout(r, backup.freezeGraceSeconds * 1000));

      // 2. One consistent database snapshot; a table lock held elsewhere must not stretch the freeze.
      const dump = startPgTool(backup.pgDump, PG_DUMP_ARGS, libpqEnv(backup.databaseUrl));
      dump.stdin.end();
      const [hashes, result] = await Promise.all([encryptTo(dump.stdout, join(dir, DB_FILE), 'db', keys.enc), dump.done]);
      if (result.exitCode !== 0) throw new Error(`pg_dump failed (exit ${result.exitCode}): ${result.stderr.split('\n')[0] ?? ''}`);
      database = { file: DB_FILE, ...hashes };
      log(`database dumped (${hashes.plainBytes} bytes)`);

      // 3. Bundles, still frozen; encrypted after the freeze ends.
      for (const repo of repos) {
        const entry: RepositoryEntry = { id: repo.id, fullName: `${repo.namespace.path}/${repo.slug}`, location: repo.deletedAt ? 'trash' : 'active', refs: 0 };
        const gitDir = repo.deletedAt ? storage.trashPathFor(repo.id) : storage.pathFor(repo.id);
        if (!(await stat(gitDir).then((s) => s.isDirectory(), () => false))) {
          entry.location = 'missing';
          plainBundles.push({ entry, path: '' });
          continue;
        }
        const refs = await runner.run({ args: ['for-each-ref', '--format=%(refname)'], gitDir });
        if (refs.exitCode !== 0) throw new Error(`cannot list refs of ${repo.id}`);
        entry.refs = refs.stdout.toString('utf8').split('\n').filter(Boolean).length;
        if (entry.refs === 0) {
          plainBundles.push({ entry, path: '' });
          continue;
        }
        const path = join(storage.root, 'tmp', `backup-${name}-${repo.id}.bundle`);
        plainBundles.push({ entry, path });
        const made = await runner.run({ args: ['bundle', 'create', '--quiet', path, '--all'], gitDir, timeoutMs: BUNDLE_TIMEOUT_MS, pool: 'write' });
        if (made.exitCode !== 0) throw new Error(`git bundle failed for ${repo.id}`);
      }
    } finally {
      await unlink(freezePath).catch(() => undefined);
      freezeEnded = new Date();
      log(`write freeze off after ${((freezeEnded.getTime() - freezeStarted.getTime()) / 1000).toFixed(1)} s`);
    }

    // 4. Encrypt the bundles; the plain copies go.
    const repositories: RepositoryEntry[] = [];
    for (const { entry, path } of plainBundles) {
      if (path) {
        const file = `repos/${entry.id}.bundle.enc`;
        entry.bundle = { file, ...(await encryptTo(createReadStream(path), join(dir, file), file, keys.enc)) };
        await rm(path, { force: true });
      }
      repositories.push(entry);
    }

    // 5. Signed manifest, written last: a directory without it is not a backup.
    const manifest: BackupManifest = {
      format: 'tayyar-backup',
      version: 1,
      startedAt: startedAt.toISOString(),
      finishedAt: new Date().toISOString(),
      app: { version: appVersion() },
      schema: { lastMigration: lastMigration?.name ?? null },
      freeze: { startedAt: freezeStarted.toISOString(), endedAt: freezeEnded.toISOString(), seconds: (freezeEnded.getTime() - freezeStarted.getTime()) / 1000 },
      database,
      repositories,
    };
    await writeFile(join(dir, MANIFEST_FILE), signManifest(manifest, keys.mac), { flag: 'wx', mode: 0o600 });

    const removed = await applyRetention(backup, name, log);
    const bytes = database.plainBytes + repositories.reduce((n, r) => n + (r.bundle?.plainBytes ?? 0), 0);
    await prisma.maintenanceRun.update({
      where: { id: run.id },
      data: {
        status: 'SUCCEEDED',
        finishedAt: new Date(),
        summary: {
          dir: name,
          repositories: repositories.length,
          empty: repositories.filter((r) => r.location !== 'missing' && r.refs === 0).length,
          missing: repositories.filter((r) => r.location === 'missing').map((r) => r.id),
          bytes,
          freezeSeconds: manifest.freeze.seconds,
          removedOld: removed,
        },
      },
    });
    log(`backup ${name} done: ${repositories.length} repositories, ${bytes} bytes before encryption`);
    return { dir, manifest };
  } catch (error) {
    for (const { path } of plainBundles) if (path) await rm(path, { force: true });
    await rm(dir, { recursive: true, force: true });
    const message = (error as Error).message.slice(0, 500);
    await prisma.maintenanceRun.update({ where: { id: run.id }, data: { status: 'FAILED', finishedAt: new Date(), summary: { error: message } } }).catch(() => undefined);
    throw error;
  }
}

/** Removes backup directories older than the retention period; only ones with our name format and a manifest. */
export async function applyRetention(backup: BackupConfig, keep: string, log: (line: string) => void): Promise<string[]> {
  const cutoff = Date.now() - backup.retentionDays * 86_400_000;
  const removed: string[] = [];
  for (const entry of await readdir(backup.dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === keep || !BACKUP_DIR_NAME.test(entry.name)) continue;
    const at = Date.parse(entry.name.replace(/T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/, 'T$1:$2:$3.$4Z'));
    if (!Number.isFinite(at) || at >= cutoff) continue;
    if (!(await stat(join(backup.dir, entry.name, MANIFEST_FILE)).then(() => true, () => false))) continue;
    await rm(join(backup.dir, entry.name), { recursive: true, force: true });
    removed.push(entry.name);
    log(`removed old backup ${entry.name}`);
  }
  return removed;
}
