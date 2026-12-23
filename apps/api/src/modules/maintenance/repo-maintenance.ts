/**
 * Scheduled repository maintenance (GIT_ENGINE_DESIGN §11, ADR-081).
 *
 * Nightly: `git maintenance run --task=gc --task=commit-graph --task=pack-refs`
 * for every repository that has something to pack. Repositories are created
 * with gc.auto=0 and pushes do not trigger maintenance (ADR-076), so without
 * this nothing is ever repacked.
 *
 * Weekly: `git fsck --no-dangling` on a rotating sample; a damaged repository
 * opens the repo_integrity alert.
 *
 * One of the two runs at a time, one repository at a time. Neither starts
 * while a backup holds the write freeze, and a run stops when one appears.
 */
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { ADVISORY_LOCKS } from '../../core/locks/advisory-locks.js';
import { AuditService, type AuditActor } from '../audit/audit.service.js';
import type { GitRunner } from '../git/git-runner.js';
import type { RepoStorage } from '../git/repo-storage.js';
import { WRITE_FREEZE_FILE } from '../git/write-gate.js';

export type RepoJobKind = 'repo_maintenance' | 'repo_fsck';

/** One repository may take this long; a huge one is killed and reported, the run goes on. */
export const REPO_JOB_TIMEOUT_MS = 15 * 60_000;
/** A RUNNING row older than this was interrupted (restart) and is marked FAILED. */
export const REPO_JOB_STALE_MS = 6 * 3_600_000;
/** Repositories checked by one weekly fsck; the window moves on every week. */
export const FSCK_SAMPLE = 25;
const WEEK_MS = 7 * 24 * 3_600_000;
/** Ids listed in a summary at most. */
const LISTED = 20;

export class RepoJobBusyError extends Error {}

export interface RepoJobDeps {
  prisma: PrismaClient;
  runner: GitRunner;
  storage: RepoStorage;
}

export interface ObjectCounts {
  /** loose objects */
  loose: number;
  packs: number;
  /** loose + packed, KiB */
  sizeKib: number;
}

/** Parses `git count-objects -v`. */
export function parseCountObjects(output: string): ObjectCounts {
  const value = (key: string) => Number(new RegExp(`^${key}: (\\d+)$`, 'm').exec(output)?.[1] ?? 0);
  return { loose: value('count'), packs: value('packs'), sizeKib: value('size') + value('size-pack') };
}

/**
 * A repository with loose objects or more than two packs has something to
 * gain. Two packs are a finished state: after a gc, objects that are no longer
 * reachable sit in a second (cruft) pack until they expire.
 */
export const needsMaintenance = (c: ObjectCounts): boolean => c.loose > 0 || c.packs > 2;

/** The repositories of this week's fsck: a window over the id order that moves by its own size every week. */
export function fsckWindow<T>(sorted: readonly T[], now: Date, size = FSCK_SAMPLE): T[] {
  if (sorted.length <= size) return [...sorted];
  const start = (Math.floor(now.getTime() / WEEK_MS) * size) % sorted.length;
  return [...sorted, ...sorted].slice(start, start + size);
}

/** Records the run and takes the turn; refuses while a maintenance or fsck run is going. */
export async function startRepoJob(prisma: PrismaClient, kind: RepoJobKind, actor: AuditActor, triggeredById: string | null, now = new Date()): Promise<string> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${ADVISORY_LOCKS.repoMaintenance})`;
    const kinds = { in: ['repo_maintenance', 'repo_fsck'] };
    await tx.maintenanceRun.updateMany({
      where: { kind: kinds, status: 'RUNNING', startedAt: { lt: new Date(now.getTime() - REPO_JOB_STALE_MS) } },
      data: { status: 'FAILED', finishedAt: now, summary: { error: 'interrupted' } },
    });
    if (await tx.maintenanceRun.findFirst({ where: { kind: kinds, status: 'RUNNING' }, select: { id: true } })) {
      throw new RepoJobBusyError('repository maintenance is already running');
    }
    const run = await tx.maintenanceRun.create({ data: { kind, status: 'RUNNING', triggeredById, startedAt: now } });
    await new AuditService().record(tx, { action: kind === 'repo_maintenance' ? 'maintenance.repositories' : 'maintenance.fsck', actor, metadata: { runId: run.id } });
    return run.id;
  });
}

const frozen = (storage: RepoStorage): Promise<boolean> => stat(join(storage.root, WRITE_FREEZE_FILE)).then(() => true, () => false);

const activeRepositoryIds = async (prisma: PrismaClient): Promise<string[]> =>
  (await prisma.repository.findMany({ where: { deletedAt: null }, select: { id: true }, orderBy: { id: 'asc' } })).map((r) => r.id);

async function counts(deps: RepoJobDeps, gitDir: string): Promise<ObjectCounts> {
  const result = await deps.runner.run({ args: ['count-objects', '-v'], gitDir });
  if (result.exitCode !== 0) throw new Error('count-objects failed');
  return parseCountObjects(result.stdout.toString('utf8'));
}

export interface RepoMaintenanceSummary {
  repositories: number;
  maintained: number;
  /** nothing to pack */
  skipped: number;
  /** no directory on disk (the reconcile reports these) */
  missing: number;
  failed: number;
  failedIds: string[];
  reclaimedKib: number;
  seconds: number;
  /** a backup started: the rest waits for the next night */
  stoppedForBackup: boolean;
}

export async function maintainRepositories(deps: RepoJobDeps): Promise<RepoMaintenanceSummary> {
  const started = Date.now();
  const ids = await activeRepositoryIds(deps.prisma);
  const s: RepoMaintenanceSummary = { repositories: ids.length, maintained: 0, skipped: 0, missing: 0, failed: 0, failedIds: [], reclaimedKib: 0, seconds: 0, stoppedForBackup: false };
  for (const id of ids) {
    if (await frozen(deps.storage)) {
      s.stoppedForBackup = true;
      break;
    }
    if (!(await deps.storage.exists(id))) {
      s.missing += 1;
      continue;
    }
    const gitDir = deps.storage.pathFor(id);
    try {
      const before = await counts(deps, gitDir);
      if (!needsMaintenance(before)) {
        s.skipped += 1;
        continue;
      }
      const result = await deps.runner.run({
        args: ['maintenance', 'run', '--quiet', '--task=gc', '--task=commit-graph', '--task=pack-refs'],
        gitDir,
        timeoutMs: REPO_JOB_TIMEOUT_MS,
      });
      if (result.exitCode !== 0) throw new Error('maintenance failed');
      const after = await counts(deps, gitDir);
      s.maintained += 1;
      s.reclaimedKib += Math.max(0, before.sizeKib - after.sizeKib);
    } catch {
      s.failed += 1;
      if (s.failedIds.length < LISTED) s.failedIds.push(id);
    }
  }
  s.seconds = Math.round((Date.now() - started) / 1000);
  return s;
}

export interface RepoFsckSummary {
  repositories: number;
  checked: number;
  missing: number;
  /** fsck reported damage (exit code other than 0) */
  corrupt: number;
  corruptIds: string[];
  /** could not be checked: timeout or another error */
  errors: number;
  seconds: number;
  stoppedForBackup: boolean;
}

export async function checkRepositories(deps: RepoJobDeps, now = new Date(), all = false): Promise<RepoFsckSummary> {
  const started = Date.now();
  const ids = await activeRepositoryIds(deps.prisma);
  const sample = all ? ids : fsckWindow(ids, now);
  const s: RepoFsckSummary = { repositories: ids.length, checked: 0, missing: 0, corrupt: 0, corruptIds: [], errors: 0, seconds: 0, stoppedForBackup: false };
  for (const id of sample) {
    if (await frozen(deps.storage)) {
      s.stoppedForBackup = true;
      break;
    }
    if (!(await deps.storage.exists(id))) {
      s.missing += 1;
      continue;
    }
    try {
      const result = await deps.runner.run({ args: ['fsck', '--no-dangling', '--no-progress'], gitDir: deps.storage.pathFor(id), timeoutMs: REPO_JOB_TIMEOUT_MS });
      s.checked += 1;
      if (result.exitCode !== 0) {
        s.corrupt += 1;
        if (s.corruptIds.length < LISTED) s.corruptIds.push(id);
      }
    } catch {
      s.errors += 1;
    }
  }
  s.seconds = Math.round((Date.now() - started) / 1000);
  return s;
}

/** Does the work of a started run and writes its result. */
export async function finishRepoJob(deps: RepoJobDeps, kind: RepoJobKind, runId: string, opts: { all?: boolean } = {}): Promise<RepoMaintenanceSummary | RepoFsckSummary> {
  try {
    const summary = kind === 'repo_maintenance' ? await maintainRepositories(deps) : await checkRepositories(deps, new Date(), opts.all);
    await deps.prisma.maintenanceRun.update({ where: { id: runId }, data: { status: 'SUCCEEDED', finishedAt: new Date(), summary: summary as object } });
    return summary;
  } catch (error) {
    await deps.prisma.maintenanceRun
      .update({ where: { id: runId }, data: { status: 'FAILED', finishedAt: new Date(), summary: { error: (error as Error).message.slice(0, 500) } } })
      .catch(() => undefined);
    throw error;
  }
}

/** Whether the nightly maintenance should start at `now`: its hour once a day, or any hour when it has not run for two days. */
export function maintenanceDue(lastStartedAt: Date | null, now: Date, hourUtc: number): boolean {
  const age = lastStartedAt ? now.getTime() - lastStartedAt.getTime() : Infinity;
  if (age >= 48 * 3_600_000) return true;
  return now.getUTCHours() === hourUtc && age >= 20 * 3_600_000;
}

/** The weekly check: a week after the last one, at the maintenance hour (any hour after 9 days). */
export function fsckDue(lastStartedAt: Date | null, now: Date, hourUtc: number): boolean {
  const age = lastStartedAt ? now.getTime() - lastStartedAt.getTime() : Infinity;
  if (age >= 9 * 24 * 3_600_000) return true;
  return now.getUTCHours() === hourUtc && age >= WEEK_MS - 4 * 3_600_000;
}
