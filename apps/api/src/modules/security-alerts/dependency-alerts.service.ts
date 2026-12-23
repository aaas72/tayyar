import { existsSync } from 'node:fs';
import { Injectable } from '@nestjs/common';
import { compareVersions, fixedVersion, isAffected, type AffectedPackage, type Ecosystem, type Manifest, type OsvRange } from '@tayyar/shared';
import { PrismaService, type Db } from '../../core/prisma/prisma.service.js';
import { GitReader } from '../git/git-reader.js';
import { RepoStorage } from '../git/repo-storage.js';
import { NotificationWriter } from '../notifications/notification-writer.js';
import { decide, type ResourceContext } from '../rbac/access-policy.js';
import { AccessService } from '../rbac/access.service.js';
import { ecosystemOf, LOCKFILE_MAX_BYTES, lockfileKind, parseLockfile, type Dependency } from './lockfiles.js';

/** Lock files read per repository (ADR-074 §3); more are listed as skipped, up to MANIFESTS_LISTED. */
export const MANIFESTS_MAX = 100;
const MANIFESTS_LISTED = 120;
/** Package names per query: well below PostgreSQL's bind parameter limit. */
const NAME_CHUNK = 5_000;
const VERSIONS_SHOWN = 10;
const NOTIFY: ReadonlySet<string> = new Set(['critical', 'high']);

/** A scan that cannot run; the message is a code the web words (ADR-084). */
export class ScanError extends Error {
  constructor(code: string) {
    super(code);
    this.name = 'ScanError';
  }
}

export type ScanOutcome = { kind: 'removed' } | { kind: 'scanned'; commit: string | null; manifests: Manifest[]; packages: number; opened: number };

interface Wanted {
  advisoryId: string;
  ecosystem: Ecosystem;
  packageName: string;
  manifestPath: string;
  versions: string[];
  fixedVersion: string | null;
  severity: string;
}

/**
 * Dependency alerts (ADR-074 §3–5, §8): reads the lock files of a
 * repository's default branch, keeps its package list, matches it against
 * the advisories and keeps the alerts in step: new ones open, gone ones
 * fixed, dismissed ones stay dismissed. New high and critical alerts are
 * told to the repository's maintainers.
 */
@Injectable()
export class DependencyAlertsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reader: GitReader,
    private readonly storage: RepoStorage,
    private readonly access: AccessService,
    private readonly notifications: NotificationWriter,
  ) {}

  /** Scans the default branch; the package list and alerts are replaced in one transaction. */
  async scan(repositoryId: string): Promise<ScanOutcome> {
    const repo = await this.prisma.repository.findFirst({
      where: { id: repositoryId, deletedAt: null, OR: [{ namespace: { projectId: null } }, { namespace: { project: { deletedAt: null } } }] },
      select: { id: true, defaultBranch: true },
    });
    if (!repo) return { kind: 'removed' };
    const gitDir = this.storage.pathFor(repo.id);
    if (!existsSync(gitDir)) throw new ScanError('scan_repo_missing');
    const commit = await this.reader.branchOid(gitDir, repo.defaultBranch);
    const manifests: Manifest[] = [];
    const deps: Array<Dependency & { manifestPath: string }> = [];
    if (commit) {
      const files = (await this.reader.treeFiles(gitDir, commit))
        .filter((f) => lockfileKind(f.path) !== null && !/(^|\/)(node_modules|vendor)\//.test(f.path))
        .sort((a, b) => (a.path < b.path ? -1 : 1));
      for (const [i, file] of files.slice(0, MANIFESTS_LISTED).entries()) {
        const kind = lockfileKind(file.path)!;
        const ecosystem = ecosystemOf(kind);
        if (i >= MANIFESTS_MAX) {
          manifests.push({ path: file.path, ecosystem, packages: 0, error: 'too_many_files' });
          continue;
        }
        if (file.size > LOCKFILE_MAX_BYTES) {
          manifests.push({ path: file.path, ecosystem, packages: 0, error: 'too_large' });
          continue;
        }
        const parsed = parseLockfile(kind, (await this.reader.readBlob(gitDir, file.oid, LOCKFILE_MAX_BYTES)).toString('utf8'));
        manifests.push({ path: file.path, ecosystem, packages: parsed.packages.length, error: parsed.error });
        for (const p of parsed.packages) deps.push({ ...p, manifestPath: file.path });
      }
    }
    const opened = await this.prisma.$transaction(
      async (tx) => {
        await tx.repositoryDependency.deleteMany({ where: { repositoryId } });
        for (let i = 0; i < deps.length; i += 5_000) {
          await tx.repositoryDependency.createMany({ data: deps.slice(i, i + 5_000).map((d) => ({ repositoryId, manifestPath: d.manifestPath, ecosystem: d.ecosystem, name: d.name, version: d.version })) });
        }
        await tx.dependencyScanRepo.updateMany({ where: { repositoryId }, data: { commitSha: commit, manifests: manifests as object[], scannedAt: new Date(), error: null } });
        return this.match(tx, repositoryId);
      },
      { timeout: 120_000 },
    );
    return { kind: 'scanned', commit, manifests, packages: deps.length, opened };
  }

  /**
   * Matches a repository's stored packages against the advisories and
   * updates its alerts; tells maintainers about new high and critical ones.
   * Returns how many alerts were opened.
   */
  async match(tx: Db, repositoryId: string): Promise<number> {
    const deps = await tx.repositoryDependency.findMany({ where: { repositoryId }, select: { ecosystem: true, name: true, version: true, manifestPath: true } });
    const wanted = new Map<string, Wanted>();
    for (const ecosystem of ['npm', 'PyPI'] as const) {
      const mine = deps.filter((d) => d.ecosystem === ecosystem);
      const names = [...new Set(mine.map((d) => d.name))];
      const byName = new Map<string, Array<AffectedPackage & { advisoryId: string; severity: string }>>();
      for (let i = 0; i < names.length; i += NAME_CHUNK) {
        const rows = await tx.securityAdvisoryPackage.findMany({
          where: { ecosystem, name: { in: names.slice(i, i + NAME_CHUNK) } },
          select: { name: true, advisoryId: true, ranges: true, versions: true, advisory: { select: { severity: true } } },
        });
        for (const r of rows) {
          const list = byName.get(r.name) ?? [];
          list.push({ advisoryId: r.advisoryId, ranges: r.ranges as unknown as OsvRange[], versions: r.versions, severity: r.advisory.severity });
          byName.set(r.name, list);
        }
      }
      for (const d of mine) {
        for (const pkg of byName.get(d.name) ?? []) {
          if (!isAffected(ecosystem, d.version, pkg)) continue;
          const key = `${pkg.advisoryId}\0${d.name}\0${d.manifestPath}`;
          const w = wanted.get(key) ?? { advisoryId: pkg.advisoryId, ecosystem, packageName: d.name, manifestPath: d.manifestPath, versions: [], fixedVersion: null, severity: pkg.severity };
          if (!w.versions.includes(d.version)) w.versions.push(d.version);
          // the fix of the highest affected version is the one that fixes them all
          const fix = fixedVersion(ecosystem, d.version, pkg);
          if (fix && (w.fixedVersion === null || (compareVersions(ecosystem, fix, w.fixedVersion) ?? 0) > 0)) w.fixedVersion = fix;
          wanted.set(key, w);
        }
      }
    }
    const existing = await tx.securityAlert.findMany({ where: { repositoryId } });
    const now = new Date();
    const fresh: Wanted[] = [];
    for (const a of existing) {
      const key = `${a.advisoryId}\0${a.packageName}\0${a.manifestPath}`;
      const w = wanted.get(key);
      wanted.delete(key);
      if (!w) {
        // updated or removed: fixed; a dismissed one too, its dismissal is in the audit log
        if (a.state !== 'fixed') await tx.securityAlert.update({ where: { id: a.id }, data: { state: 'fixed', fixedAt: now, dismissedReason: null, dismissedNote: null, dismissedById: null, dismissedAt: null } });
        continue;
      }
      const versions = this.versionsText(w);
      if (a.state === 'fixed') {
        // back to an affected version: open again, told again
        await tx.securityAlert.update({ where: { id: a.id }, data: { state: 'open', fixedAt: null, versions, fixedVersion: w.fixedVersion, severity: w.severity } });
        fresh.push(w);
      } else if (a.versions !== versions || a.fixedVersion !== w.fixedVersion || a.severity !== w.severity) {
        await tx.securityAlert.update({ where: { id: a.id }, data: { versions, fixedVersion: w.fixedVersion, severity: w.severity } });
      }
    }
    if (wanted.size > 0) {
      await tx.securityAlert.createMany({
        data: [...wanted.values()].map((w) => ({
          repositoryId,
          ecosystem: w.ecosystem,
          advisoryId: w.advisoryId,
          packageName: w.packageName,
          versions: this.versionsText(w),
          fixedVersion: w.fixedVersion,
          manifestPath: w.manifestPath,
          severity: w.severity,
        })),
        skipDuplicates: true,
      });
      fresh.push(...wanted.values());
    }
    await this.notify(tx, repositoryId, fresh.filter((w) => NOTIFY.has(w.severity)));
    return fresh.length;
  }

  /** Every repository with stored packages of this ecosystem, after new advisory data (ADR-074 §4). */
  async rematchAll(ecosystem: Ecosystem): Promise<number> {
    const repos = await this.prisma.repositoryDependency.findMany({ where: { ecosystem }, distinct: ['repositoryId'], select: { repositoryId: true } });
    // repositories that had alerts but no packages left of this ecosystem are rematched too
    const alerted = await this.prisma.securityAlert.findMany({ where: { ecosystem, state: { not: 'fixed' } }, distinct: ['repositoryId'], select: { repositoryId: true } });
    const ids = [...new Set([...repos, ...alerted].map((r) => r.repositoryId))];
    for (const id of ids) await this.prisma.$transaction((tx) => this.match(tx, id), { timeout: 120_000 });
    return ids.length;
  }

  private versionsText(w: Wanted): string {
    return [...w.versions]
      .sort((a, b) => compareVersions(w.ecosystem, a, b) ?? 0)
      .slice(0, VERSIONS_SHOWN)
      .join(',');
  }

  /** ADR-074 §8: one notification per scan, to users who may manage the alerts. */
  private async notify(tx: Db, repositoryId: string, alerts: Wanted[]): Promise<void> {
    if (alerts.length === 0) return;
    const repo = await tx.repository.findUniqueOrThrow({
      where: { id: repositoryId },
      select: { slug: true, isArchived: true, namespace: { select: { path: true, kind: true, userId: true, projectId: true } } },
    });
    const ctx: ResourceContext = {
      kind: 'repository',
      repositoryId,
      namespaceKind: repo.namespace.kind,
      ownerUserId: repo.namespace.userId,
      projectId: repo.namespace.projectId,
      // who would manage it, archived or not
      isArchived: false,
    };
    const candidates = new Set<string>();
    if (repo.namespace.userId) candidates.add(repo.namespace.userId);
    for (const m of await tx.repositoryMember.findMany({ where: { repositoryId, role: { in: ['MAINTAINER'] } }, select: { userId: true } })) candidates.add(m.userId);
    if (repo.namespace.projectId) {
      for (const m of await tx.projectMember.findMany({ where: { projectId: repo.namespace.projectId, role: { in: ['MAINTAINER', 'OWNER'] } }, select: { userId: true } })) candidates.add(m.userId);
    }
    const users = await tx.user.findMany({ where: { id: { in: [...candidates] }, status: 'ACTIVE' }, select: { id: true, systemRole: true } });
    const recipients: string[] = [];
    for (const u of users) {
      if (decide(await this.access.resolve({ userId: u.id, systemRole: u.systemRole }, ctx), 'security_alert.manage') === 'allow') recipients.push(u.id);
    }
    const packages = [...new Set(alerts.map((a) => a.packageName))];
    await this.notifications.securityAlerts(tx, {
      repository: { id: repositoryId, label: `${repo.namespace.path}/${repo.slug}` },
      count: alerts.length,
      packages,
      recipients,
    });
  }
}
