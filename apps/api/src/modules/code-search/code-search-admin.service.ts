import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { CodeSearchRebuild, CodeSearchStatus } from '@tayyar/shared';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import type { ClientContext } from '../../core/http/client-context.js';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { auditActorOf, type AuthContext } from '../auth/auth.decorators.js';
import { CodeSearchTrigger } from './code-search.trigger.js';

/** Index status for the system page and a rebuild for ADMIN (ADR-068 §10). */
@Injectable()
export class CodeSearchAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly trigger: CodeSearchTrigger,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async status(): Promise<CodeSearchStatus> {
    const [states, totals, failures, [disk]] = await Promise.all([
      this.prisma.codeSearchRepo.groupBy({ by: ['state'], _count: { _all: true } }),
      this.prisma.codeSearchRepo.aggregate({ _sum: { files: true, bytes: true }, _count: { _all: true } }),
      this.prisma.codeSearchRepo.findMany({
        where: { state: 'FAILED' },
        orderBy: { queuedAt: 'desc' },
        take: 20,
        select: { error: true, repository: { select: { slug: true, namespace: { select: { path: true } } } } },
      }),
      this.prisma.$queryRaw<Array<{ bytes: bigint }>>`
        SELECT pg_total_relation_size('code_search_files') + pg_total_relation_size('code_search_repos') AS bytes`,
    ]);
    const count = (s: string) => states.find((x) => x.state === s)?._count._all ?? 0;
    return {
      enabled: this.config.CODE_SEARCH_ENABLED,
      repositories: {
        total: totals._count._all,
        ready: count('READY'),
        queued: count('QUEUED'),
        running: count('RUNNING'),
        failed: count('FAILED'),
        partial: await this.prisma.codeSearchRepo.count({ where: { partial: true } }),
      },
      files: totals._sum.files ?? 0,
      bytes: Number(totals._sum.bytes ?? 0n),
      diskBytes: Number(disk?.bytes ?? 0n),
      failures: failures.map((f) => ({ namespace: f.repository.namespace.path, slug: f.repository.slug, error: f.error ?? '' })),
    };
  }

  /** Empties the index of one repository or of every one and queues them: everything is read again from Git. */
  async rebuild(auth: AuthContext, body: CodeSearchRebuild, client: ClientContext): Promise<{ queued: number }> {
    if (!this.config.CODE_SEARCH_ENABLED) throw new NotFoundException('search_disabled');
    return this.prisma.$transaction(async (tx) => {
      let ids: Array<{ id: string; namespaceId: string }>;
      if (body.repository) {
        const [path = '', slug = ''] = body.repository.split('/');
        const repo = await tx.repository.findFirst({ where: { activeSlug: slug, deletedAt: null, namespace: { path } }, select: { id: true, namespaceId: true } });
        if (!repo) throw new NotFoundException('repository_not_found');
        ids = [repo];
      } else {
        ids = await tx.repository.findMany({ where: { deletedAt: null }, select: { id: true, namespaceId: true } });
      }
      // a full rebuild: the indexer reads every file again
      await tx.codeSearchFile.deleteMany({ where: { repositoryId: { in: ids.map((r) => r.id) } } });
      for (const r of ids) await this.trigger.enqueue(tx, r.id);
      await this.audit.record(tx, {
        action: 'code_search.rebuild_requested',
        actor: auditActorOf(auth),
        client,
        ...(body.repository ? { repositoryId: ids[0]!.id, namespaceId: ids[0]!.namespaceId } : {}),
        metadata: { scope: body.repository ?? 'all', repositories: ids.length },
      });
      return { queued: ids.length };
    }, { timeout: 60_000 });
  }
}
