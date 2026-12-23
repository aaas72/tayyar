import { createReadStream, createWriteStream } from 'node:fs';
import { open, readdir, readFile, rm, unlink } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { AuditService } from '../audit/audit.service.js';
import type { GitRunner } from '../git/git-runner.js';
import type { RepoStorage } from '../git/repo-storage.js';
import { WRITE_FREEZE_FILE } from '../git/write-gate.js';
import { libpqEnv, type BackupConfig } from './backup-config.js';
import { backupKeys, DecryptStream, HashStream, verifyManifest } from './backup-crypto.js';
import { DB_FILE, MANIFEST_FILE, type BackupManifest, type FileEntry, type RepositoryEntry } from './backup.js';
import { finishReconcileRun, startReconcileRun, type ReconcileReport } from './reconcile.js';
import { startPgTool } from './pg-tools.js';

export class RestoreRefused extends Error {}

export interface RestoreDeps {
  backup: BackupConfig;
  /** the TARGET database, as its schema owner */
  prisma: PrismaClient;
  runner: GitRunner;
  /** the TARGET storage */
  storage: RepoStorage;
  log: (line: string) => void;
}

export interface RestoreResult {
  manifest: BackupManifest;
  restored: number;
  empty: number;
  skippedMissing: string[];
  fsckFailures: string[];
  reconcile: ReconcileReport;
}

const FILE_NAME = /^(db\.dump\.enc|repos\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.bundle\.enc)$/;
const REF_LINE = /^([0-9a-f]{40}(?:[0-9a-f]{24})?) (\S+)$/;
const FSCK_TIMEOUT_MS = 60 * 60_000;

const sink = () =>
  new Writable({
    write(_c, _e, done) {
      done();
    },
  });

/** Decrypts one file to `target` (or nowhere) and checks both SHA-256 sums of the manifest. */
async function checkedDecrypt(dir: string, entry: FileEntry, key: Buffer, target?: string): Promise<void> {
  if (!FILE_NAME.test(entry.file)) throw new RestoreRefused(`unexpected file name in the manifest: ${entry.file}`);
  const enc = new HashStream();
  const plain = new HashStream();
  await pipeline(createReadStream(join(dir, entry.file)), enc, new DecryptStream(key, entry.file === DB_FILE ? 'db' : entry.file), plain, target ? createWriteStream(target, { flags: 'wx', mode: 0o600 }) : sink());
  if (enc.digest() !== entry.encSha256 || plain.digest() !== entry.plainSha256 || plain.bytes !== entry.plainBytes) {
    throw new RestoreRefused(`${entry.file} does not match the manifest`);
  }
}

/**
 * Restore (ADR-050 §6) into an EMPTY database and EMPTY storage: manifest
 * signature and every file checked first, then pg_restore in one
 * transaction, every repository from its bundle (unbundle + update-ref, no
 * transport), git fsck, and a reconcile. The target storage stays write
 * frozen until the end; after a failure the freeze stays, and the target
 * must be emptied before the next attempt.
 */
export async function runRestore(deps: RestoreDeps, backupDir: string): Promise<RestoreResult> {
  const { backup, prisma, runner, storage, log } = deps;
  const keys = backupKeys(backup.key);

  // 1. The backup: signature, format, every file.
  const manifest = verifyManifest<BackupManifest>(await readFile(join(backupDir, MANIFEST_FILE), 'utf8'), keys.mac);
  if (manifest.format !== 'tayyar-backup' || manifest.version !== 1) throw new RestoreRefused('unsupported backup format');
  const withBundle = manifest.repositories.filter((r): r is RepositoryEntry & { bundle: FileEntry } => r.bundle !== undefined);
  for (const entry of [manifest.database, ...withBundle.map((r) => r.bundle)]) await checkedDecrypt(backupDir, entry, keys.enc);
  log(`backup ${manifest.startedAt} verified: database and ${withBundle.length} bundles`);

  // 2. The target must be empty.
  const [tables] = await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public'`;
  if ((tables?.n ?? 0) > 0) throw new RestoreRefused('the target database is not empty');
  for (const sub of ['repositories', 'trash']) {
    if ((await readdir(join(storage.root, sub)).catch(() => [])).length > 0) throw new RestoreRefused(`the target storage is not empty (${sub}/)`);
  }
  const freeze = join(storage.root, WRITE_FREEZE_FILE);
  const handle = await open(freeze, 'wx', 0o600).catch(() => {
    throw new RestoreRefused('the target storage already has a write freeze');
  });
  await handle.writeFile(`${JSON.stringify({ by: 'restore', at: new Date().toISOString() })}\n`);
  await handle.close();

  // 3. Database, in one transaction.
  const libpq = libpqEnv(backup.databaseUrl);
  const pg = startPgTool(backup.pgRestore, ['--single-transaction', '--exit-on-error', '--no-owner', '--no-password', `--dbname=${libpq.PGDATABASE}`], libpq);
  pg.stdout.resume();
  const fed = pipeline(createReadStream(join(backupDir, DB_FILE)), new DecryptStream(keys.enc, 'db'), pg.stdin).catch((e: Error) => e);
  const [result, feedError] = await Promise.all([pg.done, fed]);
  if (result.exitCode !== 0) throw new Error(`pg_restore failed (exit ${result.exitCode}): ${result.stderr.split('\n')[0] ?? ''}`);
  if (feedError) throw feedError;
  // Runs that were RUNNING when the dump was taken: this backup's own run finished after
  // the dump; any other one was cut off by it.
  await prisma.maintenanceRun.updateMany({
    where: { kind: 'backup', status: 'RUNNING', startedAt: new Date(manifest.startedAt) },
    data: { status: 'SUCCEEDED', finishedAt: new Date(manifest.finishedAt), summary: { dir: basename(backupDir), recordedBy: 'restore' } },
  });
  await prisma.maintenanceRun.updateMany({ where: { status: 'RUNNING' }, data: { status: 'FAILED', finishedAt: new Date(), summary: { error: 'interrupted (restored from a backup)' } } });
  log('database restored');

  // 4. Repositories.
  const out: RestoreResult = { manifest, restored: 0, empty: 0, skippedMissing: [], fsckFailures: [], reconcile: undefined as unknown as ReconcileReport };
  for (const entry of manifest.repositories) {
    if (entry.location === 'missing') {
      out.skippedMissing.push(entry.id);
      continue;
    }
    const row = await prisma.repository.findUnique({ where: { id: entry.id }, select: { defaultBranch: true } });
    if (!row) throw new Error(`repository ${entry.id} is in the manifest but not in the database dump`);
    const bundle = entry.bundle;
    await storage.create(entry.id, row.defaultBranch, bundle ? (gitDir) => unbundle(runner, storage, backupDir, bundle, keys.enc, gitDir, entry) : undefined);
    if (entry.location === 'trash') await storage.moveToTrash(entry.id);
    const gitDir = entry.location === 'trash' ? storage.trashPathFor(entry.id) : storage.pathFor(entry.id);
    const fsck = await runner.run({ args: ['fsck', '--full', '--no-dangling', '--no-progress'], gitDir, timeoutMs: FSCK_TIMEOUT_MS });
    if (fsck.exitCode !== 0) out.fsckFailures.push(entry.id);
    if (bundle) out.restored++;
    else out.empty++;
  }
  log(`${out.restored} repositories restored, ${out.empty} empty, ${out.skippedMissing.length} missing in the backup, fsck failures: ${out.fsckFailures.length}`);

  // 5. Record, reconcile, lift the freeze.
  const audit = new AuditService();
  const summary = {
    from: manifest.startedAt,
    lastMigration: manifest.schema.lastMigration ?? 'unknown',
    restored: out.restored,
    empty: out.empty,
    skippedMissing: out.skippedMissing,
    fsckFailures: out.fsckFailures,
  };
  await prisma.$transaction(async (tx) => {
    const now = new Date();
    await tx.maintenanceRun.create({ data: { kind: 'restore', status: out.fsckFailures.length ? 'FAILED' : 'SUCCEEDED', startedAt: now, finishedAt: now, summary } });
    await audit.record(tx, { action: 'maintenance.restore', actor: { type: 'SYSTEM' }, metadata: summary });
  });
  const runId = await startReconcileRun(prisma, { type: 'SYSTEM' }, null);
  out.reconcile = await finishReconcileRun({ prisma, runner, storage }, runId);
  if (out.fsckFailures.length > 0) throw new Error(`git fsck failed for ${out.fsckFailures.join(', ')}; the write freeze stays`);
  await unlink(freeze);
  return out;
}

/** Fills a fresh bare repository from its encrypted bundle, without any transport. */
async function unbundle(runner: GitRunner, storage: RepoStorage, backupDir: string, bundle: FileEntry, key: Buffer, gitDir: string, entry: RepositoryEntry): Promise<void> {
  const plain = join(storage.root, 'tmp', `restore-${entry.id}.bundle`);
  await rm(plain, { force: true });
  try {
    await checkedDecrypt(backupDir, bundle, key, plain);
    const listed = await runner.run({ args: ['bundle', 'unbundle', plain], gitDir, timeoutMs: FSCK_TIMEOUT_MS, pool: 'write' });
    if (listed.exitCode !== 0) throw new Error(`git bundle unbundle failed for ${entry.id}`);
    const refs = listed.stdout
      .toString('utf8')
      .split('\n')
      .map((line) => REF_LINE.exec(line.trim()))
      .filter((m): m is RegExpExecArray => m !== null && m[2] !== 'HEAD' && m[2]!.startsWith('refs/'));
    if (refs.length !== entry.refs) throw new Error(`bundle of ${entry.id} has ${refs.length} refs, the manifest says ${entry.refs}`);
    const update = await runner.run({ args: ['update-ref', '--stdin', '-z'], gitDir, pool: 'write', stdin: refs.map((m) => `create ${m[2]}\0${m[1]}\0`).join('') });
    if (update.exitCode !== 0) throw new Error(`git update-ref failed for ${entry.id}`);
  } finally {
    await rm(plain, { force: true });
  }
}
