import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import {
  ADVISORY_SEVERITIES,
  ADVISORY_STALE_DAYS,
  SECURITY_ALERT_PAGE_SIZE,
  type DismissReason,
  type DismissSecurityAlert,
  type Manifest,
  type SecurityAlert,
  type SecurityAlertList,
  type SecurityAlertListQuerySchema,
  type SecuritySummary,
} from '@tayyar/shared';
import type { z } from 'zod';
import type { ClientContext } from '../../core/http/client-context.js';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import type { SecurityAlert as AlertRow } from '../../generated/prisma/client.js';
import { AuditService } from '../audit/audit.service.js';
import { auditActorOf, type AuthContext } from '../auth/auth.decorators.js';
import { decide } from '../rbac/access-policy.js';
import type { ResourceGrant } from '../rbac/permission.guard.js';
import type { ResolvedRepository } from '../repositories/repository.resolver.js';

type Grant = ResourceGrant<ResolvedRepository>;
type Severity = SecurityAlert['severity'];
/** Alerts of one state sorted in memory: a repository has hundreds at most; past this, the newest. */
const LIST_MAX = 5_000;
const RANK: Record<string, number> = Object.fromEntries(ADVISORY_SEVERITIES.map((s, i) => [s, i]));

/** The "Security" tab (ADR-074 §5, §7, §9) and the administration summary. */
@Injectable()
export class SecurityAlertsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(grant: Grant, q: z.infer<typeof SecurityAlertListQuerySchema>): Promise<SecurityAlertList> {
    const repositoryId = grant.resource.repository.id;
    const where = { repositoryId, state: q.state, ...(q.severity ? { severity: q.severity } : {}) };
    const [rows, states, severities, scan, sources] = await Promise.all([
      this.prisma.securityAlert.findMany({ where, orderBy: { createdAt: 'desc' }, take: LIST_MAX, include: { dismissedBy: { select: { username: true } } } }),
      this.prisma.securityAlert.groupBy({ by: ['state'], where: { repositoryId }, _count: { _all: true } }),
      this.prisma.securityAlert.groupBy({ by: ['severity'], where: { repositoryId, state: 'open' }, _count: { _all: true } }),
      this.prisma.dependencyScanRepo.findUnique({ where: { repositoryId } }),
      this.prisma.advisorySource.findMany({ select: { ecosystem: true, importedAt: true }, orderBy: { ecosystem: 'asc' } }),
    ]);
    // most severe first, then newest
    rows.sort((a, b) => (RANK[a.severity] ?? 9) - (RANK[b.severity] ?? 9) || b.createdAt.getTime() - a.createdAt.getTime());
    const page = rows.slice((q.page - 1) * SECURITY_ALERT_PAGE_SIZE, q.page * SECURITY_ALERT_PAGE_SIZE);
    const advisories = await this.prisma.securityAdvisory.findMany({
      where: { OR: page.map((r) => ({ ecosystem: r.ecosystem, id: r.advisoryId })) },
      select: { ecosystem: true, id: true, aliases: true, summary: true, malicious: true },
    });
    const byId = new Map(advisories.map((a) => [`${a.ecosystem}\0${a.id}`, a]));
    const stateCount = (s: string) => states.find((x) => x.state === s)?._count._all ?? 0;
    const severityCount = (s: string) => severities.find((x) => x.severity === s)?._count._all ?? 0;
    return {
      items: page.map((r) => this.toDto(r, byId.get(`${r.ecosystem}\0${r.advisoryId}`))),
      page: q.page,
      pageSize: SECURITY_ALERT_PAGE_SIZE,
      total: rows.length,
      counts: { open: stateCount('open'), fixed: stateCount('fixed'), dismissed: stateCount('dismissed') },
      severities: { critical: severityCount('critical'), high: severityCount('high'), moderate: severityCount('moderate'), low: severityCount('low'), unknown: severityCount('unknown') },
      scan: scan && {
        state: scan.state.toLowerCase() as 'queued' | 'running' | 'ready' | 'failed',
        scannedAt: scan.scannedAt?.toISOString() ?? null,
        commit: scan.commitSha,
        manifests: (Array.isArray(scan.manifests) ? scan.manifests : []) as unknown as Manifest[],
        error: scan.error,
      },
      database: sources.map((s) => ({
        ecosystem: s.ecosystem as 'npm' | 'PyPI',
        importedAt: s.importedAt?.toISOString() ?? null,
        stale: s.importedAt !== null && Date.now() - s.importedAt.getTime() > ADVISORY_STALE_DAYS * 24 * 60 * 60_000,
      })),
      viewer: { canManage: decide(grant.access, 'security_alert.manage') === 'allow' },
    };
  }

  async dismiss(grant: Grant, auth: AuthContext, id: string, body: DismissSecurityAlert, client: ClientContext): Promise<SecurityAlert> {
    const repositoryId = grant.resource.repository.id;
    return this.prisma.$transaction(async (tx) => {
      const alert = await tx.securityAlert.findFirst({ where: { id, repositoryId } });
      if (!alert) throw new NotFoundException('security_alert_not_found');
      if (alert.state !== 'open') throw new ConflictException('security_alert_not_open');
      const note = body.note && body.note.length > 0 ? body.note : null;
      const updated = await tx.securityAlert.update({
        where: { id },
        data: { state: 'dismissed', dismissedReason: body.dismissedReason, dismissedNote: note, dismissedById: auth.user.id, dismissedAt: new Date() },
        include: { dismissedBy: { select: { username: true } } },
      });
      // the note is not audited (ADR-074 §10)
      await this.audit.record(tx, {
        action: 'security_alert.dismissed',
        actor: auditActorOf(auth),
        target: { type: 'security_alert', id },
        metadata: { repository: grant.resource.label, advisory: alert.advisoryId, package: alert.packageName, reason: body.dismissedReason },
        client,
      });
      return this.toDto(updated, await tx.securityAdvisory.findUnique({ where: { ecosystem_id: { ecosystem: alert.ecosystem, id: alert.advisoryId } } }));
    });
  }

  async reopen(grant: Grant, auth: AuthContext, id: string, client: ClientContext): Promise<SecurityAlert> {
    const repositoryId = grant.resource.repository.id;
    return this.prisma.$transaction(async (tx) => {
      const alert = await tx.securityAlert.findFirst({ where: { id, repositoryId } });
      if (!alert) throw new NotFoundException('security_alert_not_found');
      if (alert.state !== 'dismissed') throw new ConflictException('security_alert_not_dismissed');
      const updated = await tx.securityAlert.update({
        where: { id },
        data: { state: 'open', dismissedReason: null, dismissedNote: null, dismissedById: null, dismissedAt: null },
        include: { dismissedBy: { select: { username: true } } },
      });
      await this.audit.record(tx, {
        action: 'security_alert.reopened',
        actor: auditActorOf(auth),
        target: { type: 'security_alert', id },
        metadata: { repository: grant.resource.label, advisory: alert.advisoryId, package: alert.packageName },
        client,
      });
      return this.toDto(updated, await tx.securityAdvisory.findUnique({ where: { ecosystem_id: { ecosystem: alert.ecosystem, id: alert.advisoryId } } }));
    });
  }

  /** Open alerts of every live repository (ADMIN, AUDITOR; ADR-074 §7). */
  async summary(): Promise<SecuritySummary> {
    const live = { deletedAt: null, OR: [{ namespace: { projectId: null } }, { namespace: { project: { deletedAt: null } } }] };
    const [groups, scanned] = await Promise.all([
      this.prisma.securityAlert.groupBy({ by: ['repositoryId', 'severity'], where: { state: 'open', repository: live }, _count: { _all: true } }),
      this.prisma.dependencyScanRepo.count({ where: { scannedAt: { not: null }, repository: live } }),
    ]);
    const ids = [...new Set(groups.map((g) => g.repositoryId))];
    const repos = await this.prisma.repository.findMany({
      where: { id: { in: ids } },
      select: { id: true, slug: true, namespace: { select: { path: true } }, dependencyScan: { select: { scannedAt: true } } },
    });
    const items = repos.map((r) => {
      const count = (s: Severity) => groups.find((g) => g.repositoryId === r.id && g.severity === s)?._count._all ?? 0;
      return {
        repository: `${r.namespace.path}/${r.slug}`,
        critical: count('critical'),
        high: count('high'),
        moderate: count('moderate'),
        low: count('low'),
        unknown: count('unknown'),
        scannedAt: r.dependencyScan?.scannedAt?.toISOString() ?? null,
      };
    });
    items.sort((a, b) => b.critical - a.critical || b.high - a.high || b.moderate - a.moderate || a.repository.localeCompare(b.repository));
    return { items, scanned };
  }

  private toDto(
    r: AlertRow & { dismissedBy: { username: string } | null },
    advisory: { aliases: string[]; summary: string; malicious: boolean } | null | undefined,
  ): SecurityAlert {
    return {
      id: r.id,
      state: r.state as SecurityAlert['state'],
      severity: r.severity as Severity,
      ecosystem: r.ecosystem as 'npm' | 'PyPI',
      packageName: r.packageName,
      versions: r.versions.split(',').filter((v) => v.length > 0),
      fixedVersion: r.fixedVersion,
      manifestPath: r.manifestPath,
      advisory: { id: r.advisoryId, aliases: advisory?.aliases ?? [], summary: advisory?.summary ?? '', malicious: advisory?.malicious ?? r.advisoryId.startsWith('MAL-') },
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
      fixedAt: r.fixedAt?.toISOString() ?? null,
      dismissed:
        r.state === 'dismissed' && r.dismissedReason && r.dismissedAt
          ? { reason: r.dismissedReason as DismissReason, note: r.dismissedNote, by: r.dismissedBy?.username ?? '', at: r.dismissedAt.toISOString() }
          : null,
    };
  }
}
