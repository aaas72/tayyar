import { existsSync } from 'node:fs';
import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import { GitReader } from '../git/git-reader.js';
import { RepoStorage } from '../git/repo-storage.js';
import { CodeIndexer, IndexError } from './code-indexer.js';
import { CodeSearchTrigger } from './code-search.trigger.js';

export const INDEX_INTERVAL_MS = 3_000;
/** one pass indexes repositories one after another for about this long */
const PASS_BUDGET_MS = 20_000;
/** a job a crashed worker held goes back to the queue after this long */
const LEASE_SECONDS = 900;
const SWEEP_EVERY = 200; // passes: about every 10 minutes

export interface IndexPassResult {
  ready: number;
  failed: number;
}

/**
 * The code search queue (ADR-068 §3): every 3 s, one repository at a time,
 * claimed with FOR UPDATE SKIP LOCKED; the work runs outside any
 * transaction. The sweep queues what an event missed: repositories never
 * indexed (new installation, restore), indexed at another commit or branch,
 * or failed; it removes deleted repositories' rows.
 */
@Injectable()
export class CodeIndexJobs implements OnApplicationBootstrap {
  private readonly logger = new Logger('CodeSearch');
  private running = false;
  private passes = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly indexer: CodeIndexer,
    private readonly trigger: CodeSearchTrigger,
    private readonly reader: GitReader,
    private readonly repos: RepoStorage,
    private readonly registry: SchedulerRegistry,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.SCHEDULER_ENABLED || !this.config.CODE_SEARCH_ENABLED) return;
    const handle = setInterval(() => void this.tick(), INDEX_INTERVAL_MS);
    handle.unref();
    this.registry.addInterval('code-search-index', handle);
  }

  private async tick(): Promise<void> {
    if (++this.passes % SWEEP_EVERY === 1) await this.sweep().catch((e: Error) => this.logger.error(`code search sweep failed: ${e.name}`));
    await this.indexNow();
  }

  /** Works through the queue for one pass; never overlaps itself. */
  async indexNow(budgetMs = PASS_BUDGET_MS): Promise<IndexPassResult> {
    const result: IndexPassResult = { ready: 0, failed: 0 };
    if (this.running) return result;
    this.running = true;
    const started = Date.now();
    try {
      await this.prisma.$executeRaw`
        UPDATE code_search_repos SET state = 'QUEUED', leased_until = NULL
        WHERE state = 'RUNNING' AND leased_until < now()`;
      while (Date.now() - started < budgetMs) {
        const [claimed] = await this.prisma.$queryRaw<{ repository_id: string }[]>`
          UPDATE code_search_repos SET state = 'RUNNING', leased_until = now() + make_interval(secs => ${LEASE_SECONDS})
          WHERE repository_id IN (
            SELECT repository_id FROM code_search_repos
            WHERE state = 'QUEUED'
            ORDER BY queued_at
            LIMIT 1
            FOR UPDATE SKIP LOCKED)
          RETURNING repository_id`;
        if (!claimed) break;
        result[(await this.indexOne(claimed.repository_id)) ? 'ready' : 'failed']++;
      }
      if (result.ready + result.failed > 0) this.logger.log(`indexed=${result.ready} failed=${result.failed}`);
      return result;
    } catch (error) {
      this.logger.error(`code search pass failed: ${(error as Error).name}`);
      return result;
    } finally {
      this.running = false;
    }
  }

  private async indexOne(repositoryId: string): Promise<boolean> {
    try {
      const outcome = await this.indexer.index(repositoryId);
      if (outcome.kind === 'removed') return true;
      // the counts always; READY only if nobody queued it again meanwhile
      await this.prisma.codeSearchRepo.updateMany({
        where: { repositoryId },
        data: { commitSha: outcome.commit, branch: outcome.branch, files: outcome.files, bytes: BigInt(outcome.bytes), partial: outcome.partial, error: null, indexedAt: new Date() },
      });
      await this.prisma.codeSearchRepo.updateMany({ where: { repositoryId, state: 'RUNNING' }, data: { state: 'READY', leasedUntil: null } });
      return true;
    } catch (error) {
      this.logger.error(`code search index of ${repositoryId} failed: ${(error as Error).name}`);
      // a code the web words (ADR-084)
      const message = error instanceof IndexError ? error.message : 'code_index_unexpected';
      await this.prisma.codeSearchRepo.updateMany({ where: { repositoryId, state: 'RUNNING' }, data: { state: 'FAILED', error: message.slice(0, 500), leasedUntil: null } });
      return false;
    }
  }

  /** Queues what is out of date or failed; drops rows of deleted repositories. Returns how many were queued. */
  async sweep(): Promise<number> {
    await this.prisma.codeSearchFile.deleteMany({ where: { repository: { OR: [{ deletedAt: { not: null } }, { namespace: { project: { deletedAt: { not: null } } } }] } } });
    await this.prisma.codeSearchRepo.deleteMany({ where: { repository: { OR: [{ deletedAt: { not: null } }, { namespace: { project: { deletedAt: { not: null } } } }] } } });
    const repos = await this.prisma.repository.findMany({
      where: { deletedAt: null, OR: [{ namespace: { projectId: null } }, { namespace: { project: { deletedAt: null } } }] },
      select: { id: true, defaultBranch: true, codeSearch: { select: { state: true, commitSha: true, branch: true } } },
    });
    let queued = 0;
    for (const repo of repos) {
      const state = repo.codeSearch;
      let stale = !state || state.state === 'FAILED';
      if (state?.state === 'READY') {
        const gitDir = this.repos.pathFor(repo.id);
        if (!existsSync(gitDir)) continue;
        const head = await this.reader.branchOid(gitDir, repo.defaultBranch);
        stale = state.branch !== repo.defaultBranch || state.commitSha !== head;
      }
      if (!stale) continue;
      await this.trigger.enqueue(this.prisma, repo.id);
      queued++;
    }
    if (queued > 0) this.logger.log(`sweep queued=${queued}`);
    return queued;
  }
}
