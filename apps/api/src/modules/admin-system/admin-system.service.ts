import { statfs } from 'node:fs/promises';
import { Inject, Injectable } from '@nestjs/common';
import { storageLevel, type AdminProjectList, type AdminProjectListQuery, type SystemStatus } from '@tayyar/shared';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import { appVersion } from '../../core/version.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { AuditChainService } from '../audit/audit-chain.service.js';
import { smtpSummary } from '../email/mail-transport.js';
import { EmailOutboxService } from '../email/email-outbox.service.js';
import { GitRunner } from '../git/git-runner.js';
import { WriteGate } from '../git/write-gate.js';
import { MaintenanceService } from '../maintenance/maintenance.service.js';

export const PROJECT_PAGE_SIZE = 50;

/** The admin overview (Phase 9 plan §3): read only, for ADMIN and AUDITOR. */
@Injectable()
export class AdminSystemService {
  private gitVersion: string | undefined;

  constructor(
    private readonly prisma: PrismaService,
    private readonly runner: GitRunner,
    private readonly gate: WriteGate,
    private readonly chain: AuditChainService,
    private readonly outbox: EmailOutboxService,
    private readonly maintenance: MaintenanceService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async status(): Promise<SystemStatus> {
    const since = new Date(Date.now() - 24 * 3_600_000);
    const [users, projects, activeRepos, trashRepos, openPrs, [db], mails, backlog, chain, runs, writeBlock, fs, git, pages] = await Promise.all([
      this.prisma.user.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.project.count({ where: { deletedAt: null } }),
      this.prisma.repository.count({ where: { deletedAt: null } }),
      this.prisma.repository.count({ where: { deletedAt: { not: null } } }),
      this.prisma.pullRequest.count({ where: { state: 'OPEN', repository: { deletedAt: null } } }),
      this.prisma.$queryRaw<{ size: bigint }[]>`SELECT pg_database_size(current_database()) AS size`,
      this.prisma.emailOutbox.groupBy({ by: ['status'], where: { createdAt: { gte: since } }, _count: { _all: true } }),
      this.prisma.emailOutbox.count({ where: { status: 'PENDING' } }),
      this.chain.status(),
      Promise.all((['backup', 'restore', 'reconcile', 'audit_verify'] as const).map((kind) => this.maintenance.runs({ kind, limit: 1 }).then((r) => r[0] ?? null))),
      this.gate.blocked(),
      statfs(this.config.GIT_STORAGE_ROOT),
      this.git(),
      this.prisma.pagesBuild.aggregate({ where: { state: 'READY' }, _sum: { bytes: true } }),
    ]);
    const byStatus = (list: { status: string; _count: { _all: number } }[], status: string) => list.find((u) => u.status === status)?._count._all ?? 0;
    // Like df: used / (used + available to unprivileged users).
    const used = (fs.blocks - fs.bfree) * fs.bsize;
    const free = fs.bavail * fs.bsize;
    const usedPercent = used + free > 0 ? Math.round((used / (used + free)) * 1000) / 10 : 0;
    const [lastBackup, lastRestore, lastReconcile, lastAuditVerify] = runs;
    return {
      version: { app: appVersion(), node: process.versions.node, git },
      counts: {
        users: { active: byStatus(users, 'ACTIVE'), suspended: byStatus(users, 'SUSPENDED'), deactivated: byStatus(users, 'DEACTIVATED') },
        projects,
        repositories: { active: activeRepos, trash: trashRepos },
        openPullRequests: openPrs,
      },
      storage: { totalBytes: fs.blocks * fs.bsize, freeBytes: free, usedPercent, level: storageLevel(usedPercent), writeBlock, pagesBytes: Number(pages._sum.bytes ?? 0) },
      database: { sizeBytes: Number(db?.size ?? 0) },
      maintenance: {
        lastBackup,
        lastRestore,
        lastReconcile,
        lastAuditVerify,
        lastSeal: chain.lastSealedSeq ? { seq: chain.lastSealedSeq, at: chain.lastSealedAt } : null,
        unsealed: chain.unsealed,
      },
      email: {
        enabled: this.outbox.enabled,
        smtp: smtpSummary(this.config),
        last24h: { pending: byStatus(mails, 'PENDING'), sent: byStatus(mails, 'SENT'), failed: byStatus(mails, 'FAILED') },
        backlog,
      },
    };
  }

  async projects(q: AdminProjectListQuery): Promise<AdminProjectList> {
    const where: Prisma.ProjectWhereInput = { deletedAt: null };
    if (q.q) {
      where.OR = [{ name: { contains: q.q, mode: 'insensitive' } }, { namespace: { path: { contains: q.q.toLowerCase() } } }];
    }
    const [total, rows] = await Promise.all([
      this.prisma.project.count({ where }),
      this.prisma.project.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (q.page - 1) * PROJECT_PAGE_SIZE,
        take: PROJECT_PAGE_SIZE,
        select: {
          id: true,
          name: true,
          description: true,
          createdAt: true,
          namespace: { select: { path: true, _count: { select: { repositories: { where: { deletedAt: null } } } } } },
          _count: { select: { members: true } },
        },
      }),
    ]);
    return {
      items: rows.map((p) => ({
        id: p.id,
        name: p.name,
        path: p.namespace?.path ?? '',
        description: p.description,
        members: p._count.members,
        repositories: p.namespace?._count.repositories ?? 0,
        createdAt: p.createdAt.toISOString(),
      })),
      page: q.page,
      pageSize: PROJECT_PAGE_SIZE,
      total,
    };
  }

  private async git(): Promise<string> {
    this.gitVersion ??= (await this.runner.version()).join('.');
    return this.gitVersion;
  }
}
