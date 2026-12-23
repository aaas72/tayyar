import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { AuditService, type AuditActor } from '../audit/audit.service.js';
import type { GitRunner } from '../git/git-runner.js';
import type { RepoStorage } from '../git/repo-storage.js';
import { ADVISORY_LOCKS } from '../../core/locks/advisory-locks.js';

/**
 * Reconciliation (ADR-050 §7): the refs on disk are the source of truth.
 * Reports what does not match. Only with `apply` (the command line's
 * --apply; never from the API or the weekly job) it repairs what is safe:
 * a stray directory in repositories/ moves to trash/, an open PR whose head
 * object is gone takes the commit of its refs/pull/<n>/head. Nothing is
 * ever deleted.
 */
export interface ReconcileReport {
  repositories: number;
  /** repository rows without their directory */
  missingOnDisk: { id: string; fullName: string; location: 'active' | 'trash' }[];
  /** directories without a matching row (or in the wrong place) */
  strayDirectories: { path: string; action: 'moved_to_trash' | 'can_move_to_trash' | 'too_recent' | 'reported' }[];
  /** open PRs whose head object is gone but whose refs/pull/<n>/head exists */
  prHeadRepair: { repositoryId: string; number: number; from: string; to: string; applied: boolean }[];
  prHeadMissing: { repositoryId: string; number: number; headSha: string }[];
  releasesWithoutTag: { repositoryId: string; tagName: string }[];
  /** git.push.attempted older than 24 h without git.push / git.push.rejected within an hour (last 30 days) */
  unfinishedPushes: { count: number; sample: { seq: string; repositoryId: string | null; at: string }[] };
  applied: boolean;
  clean: boolean;
}

export interface ReconcileDeps {
  prisma: PrismaClient;
  runner: GitRunner;
  storage: RepoStorage;
  /** repair what is safe (command line --apply only) */
  apply?: boolean;
  now?: () => Date;
}

const UUID_GIT = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.git$/;
/** A directory younger than this may be a repository whose creating transaction has not committed yet. */
const STRAY_MIN_AGE_MS = 60 * 60_000;
const SAMPLE = 50;
const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

export async function reconcile(deps: ReconcileDeps): Promise<ReconcileReport> {
  const { prisma, runner, storage } = deps;
  const apply = deps.apply === true;
  const now = (deps.now ?? (() => new Date()))();
  const repos = await prisma.repository.findMany({
    select: { id: true, slug: true, deletedAt: true, namespace: { select: { path: true } } },
  });
  const byId = new Map(repos.map((r) => [r.id, r]));
  const report: ReconcileReport = {
    repositories: repos.length,
    missingOnDisk: [],
    strayDirectories: [],
    prHeadRepair: [],
    prHeadMissing: [],
    releasesWithoutTag: [],
    unfinishedPushes: { count: 0, sample: [] },
    applied: apply,
    clean: true,
  };

  // 1. Rows without directories.
  const onDisk = new Set<string>();
  for (const r of repos) {
    const dir = r.deletedAt ? storage.trashPathFor(r.id) : storage.pathFor(r.id);
    if (await isDirectory(dir)) onDisk.add(r.id);
    else report.missingOnDisk.push({ id: r.id, fullName: `${r.namespace.path}/${r.slug}`, location: r.deletedAt ? 'trash' : 'active' });
  }

  // 2. Directories without rows. repositories/<xx>/<yy>/<id>.git and trash/<id>.git.
  const root = storage.root;
  const moved = new Set<string>();
  for (const a of await readdir(join(root, 'repositories')).catch(() => [])) {
    for (const b of await readdir(join(root, 'repositories', a)).catch(() => [])) {
      for (const name of await readdir(join(root, 'repositories', a, b)).catch(() => [])) {
        const rel = `repositories/${a}/${b}/${name}`;
        const id = UUID_GIT.exec(name)?.[1];
        const row = id ? byId.get(id) : undefined;
        if (row && !row.deletedAt && storage.pathFor(row.id) === join(root, rel)) continue;
        if (!id || row || (await isDirectory(storage.trashPathFor(id)))) {
          report.strayDirectories.push({ path: rel, action: 'reported' });
          continue;
        }
        const info = await stat(join(root, rel)).catch(() => null);
        if (!info || now.getTime() - info.mtime.getTime() < STRAY_MIN_AGE_MS) {
          report.strayDirectories.push({ path: rel, action: 'too_recent' });
          continue;
        }
        if (!apply) {
          report.strayDirectories.push({ path: rel, action: 'can_move_to_trash' });
          continue;
        }
        await storage.moveToTrash(id);
        moved.add(id);
        report.strayDirectories.push({ path: rel, action: 'moved_to_trash' });
      }
    }
  }
  for (const name of await readdir(join(root, 'trash')).catch(() => [])) {
    const id = UUID_GIT.exec(name)?.[1];
    const row = id ? byId.get(id) : undefined;
    if (!row?.deletedAt && !(id && moved.has(id))) report.strayDirectories.push({ path: `trash/${name}`, action: 'reported' });
  }

  // 3. Open pull requests whose head object is gone.
  const prs = await prisma.pullRequest.findMany({ where: { state: 'OPEN' }, select: { id: true, repositoryId: true, number: true, headSha: true } });
  for (const [repositoryId, list] of groupBy(prs, (p) => p.repositoryId)) {
    const repo = byId.get(repositoryId);
    if (!repo || repo.deletedAt || !onDisk.has(repositoryId)) continue;
    const gitDir = storage.pathFor(repositoryId);
    const check = await runner.run({ args: ['cat-file', '--batch-check=%(objectname) %(objecttype)'], gitDir, stdin: `${list.map((p) => p.headSha).join('\n')}\n` });
    const missing = new Set(
      check.stdout
        .toString('utf8')
        .split('\n')
        .filter((line) => / missing$/.test(line) || (line.trim() && !/ commit$/.test(line)))
        .map((line) => line.split(' ')[0]!),
    );
    for (const pr of list.filter((p) => missing.has(p.headSha))) {
      const ref = await runner.run({ args: ['rev-parse', '--verify', '--quiet', `refs/pull/${pr.number}/head^{commit}`], gitDir });
      const to = ref.stdout.toString('utf8').trim();
      if (ref.exitCode === 0 && SHA.test(to)) {
        const applied = apply && (await prisma.pullRequest.updateMany({ where: { id: pr.id, headSha: pr.headSha }, data: { headSha: to } })).count === 1;
        report.prHeadRepair.push({ repositoryId, number: pr.number, from: pr.headSha, to, applied });
      } else {
        report.prHeadMissing.push({ repositoryId, number: pr.number, headSha: pr.headSha });
      }
    }
  }

  // 4. Published releases whose tag is gone.
  const releases = await prisma.release.findMany({ where: { publishedAt: { not: null } }, select: { repositoryId: true, tagName: true } });
  for (const [repositoryId, list] of groupBy(releases, (r) => r.repositoryId)) {
    const repo = byId.get(repositoryId);
    if (!repo || repo.deletedAt || !onDisk.has(repositoryId)) continue;
    const tags = await runner.run({ args: ['for-each-ref', '--format=%(refname)', 'refs/tags/'], gitDir: storage.pathFor(repositoryId) });
    const have = new Set(tags.stdout.toString('utf8').split('\n').filter(Boolean));
    for (const r of list) if (!have.has(`refs/tags/${r.tagName}`)) report.releasesWithoutTag.push({ repositoryId, tagName: r.tagName });
  }

  // 5. Pushes the hook allowed but that never finished.
  const unfinished = await prisma.$queryRaw<{ seq: bigint; repository_id: string | null; occurred_at: Date }[]>`
    SELECT a.seq, a.repository_id, a.occurred_at FROM audit_logs a
    WHERE a.action = 'git.push.attempted'
      AND a.occurred_at <= ${new Date(now.getTime() - 24 * 3_600_000)}
      AND a.occurred_at > ${new Date(now.getTime() - 30 * 86_400_000)}
      AND NOT EXISTS (
        SELECT 1 FROM audit_logs b
        WHERE b.action IN ('git.push', 'git.push.rejected')
          AND b.repository_id IS NOT DISTINCT FROM a.repository_id
          AND b.actor_id IS NOT DISTINCT FROM a.actor_id
          AND b.occurred_at >= a.occurred_at
          AND b.occurred_at <= a.occurred_at + interval '1 hour')
    ORDER BY a.seq DESC`;
  report.unfinishedPushes = {
    count: unfinished.length,
    sample: unfinished.slice(0, SAMPLE).map((u) => ({ seq: u.seq.toString(), repositoryId: u.repository_id, at: u.occurred_at.toISOString() })),
  };

  report.clean =
    report.missingOnDisk.length === 0 &&
    report.strayDirectories.length === 0 &&
    report.prHeadRepair.length === 0 &&
    report.prHeadMissing.length === 0 &&
    report.releasesWithoutTag.length === 0 &&
    report.unfinishedPushes.count === 0;
  return report;
}

/** The report in maintenance_runs.summary: counts plus at most 50 items per list. */
export function reconcileSummary(r: ReconcileReport): Record<string, unknown> {
  const cut = <T>(list: T[]) => ({ count: list.length, items: list.slice(0, SAMPLE) });
  return {
    clean: r.clean,
    applied: r.applied,
    repositories: r.repositories,
    missingOnDisk: cut(r.missingOnDisk),
    strayDirectories: cut(r.strayDirectories),
    prHeadRepair: cut(r.prHeadRepair),
    prHeadMissing: cut(r.prHeadMissing),
    releasesWithoutTag: cut(r.releasesWithoutTag),
    unfinishedPushes: r.unfinishedPushes,
  };
}

/** Advisory lock (transaction scoped) around "is a reconcile running? → start one". */
/** A RUNNING row older than this belongs to a process that died. */
export const RECONCILE_STALE_MS = 2 * 3_600_000;

export class ReconcileBusyError extends Error {}

/**
 * Records a reconcile run in maintenance_runs and the audit log. Refuses
 * while another one runs; a RUNNING row older than 2 h is marked FAILED.
 */
export async function startReconcileRun(prisma: PrismaClient, actor: AuditActor, triggeredById: string | null, opts: { apply?: boolean; now?: Date } = {}): Promise<string> {
  const now = opts.now ?? new Date();
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${ADVISORY_LOCKS.reconcile})`;
    await tx.maintenanceRun.updateMany({
      where: { kind: 'reconcile', status: 'RUNNING', startedAt: { lt: new Date(now.getTime() - RECONCILE_STALE_MS) } },
      data: { status: 'FAILED', finishedAt: now, summary: { error: 'interrupted' } },
    });
    if (await tx.maintenanceRun.findFirst({ where: { kind: 'reconcile', status: 'RUNNING' }, select: { id: true } })) throw new ReconcileBusyError('a reconcile is already running');
    const run = await tx.maintenanceRun.create({ data: { kind: 'reconcile', status: 'RUNNING', triggeredById, startedAt: now } });
    await new AuditService().record(tx, { action: 'maintenance.reconcile', actor, metadata: { runId: run.id, apply: opts.apply === true } });
    return run.id;
  });
}

export async function finishReconcileRun(deps: ReconcileDeps, runId: string): Promise<ReconcileReport> {
  try {
    const report = await reconcile(deps);
    await deps.prisma.maintenanceRun.update({ where: { id: runId }, data: { status: 'SUCCEEDED', finishedAt: new Date(), summary: reconcileSummary(report) as object } });
    return report;
  } catch (error) {
    await deps.prisma.maintenanceRun
      .update({ where: { id: runId }, data: { status: 'FAILED', finishedAt: new Date(), summary: { error: (error as Error).message.slice(0, 500) } } })
      .catch(() => undefined);
    throw error;
  }
}

function groupBy<T>(list: T[], key: (t: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const item of list) map.set(key(item), [...(map.get(key(item)) ?? []), item]);
  return map;
}

async function isDirectory(path: string): Promise<boolean> {
  return stat(path).then((s) => s.isDirectory(), () => false);
}
