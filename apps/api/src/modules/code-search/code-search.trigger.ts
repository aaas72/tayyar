import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import type { Db } from '../../core/prisma/prisma.service.js';

/**
 * Queues a repository for the code search index (ADR-068 §3), inside the
 * caller's transaction: a push that rolls back queues nothing. A repository
 * already queued keeps its place; one being indexed is queued again and
 * indexed once more after the current pass.
 */
@Injectable()
export class CodeSearchTrigger {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  async enqueue(tx: Db, repositoryId: string): Promise<void> {
    if (!this.config.CODE_SEARCH_ENABLED) return;
    await tx.$executeRaw`
      INSERT INTO code_search_repos (repository_id, state, queued_at)
      VALUES (${repositoryId}::uuid, 'QUEUED', now())
      ON CONFLICT (repository_id) DO UPDATE
        SET state = 'QUEUED',
            queued_at = CASE WHEN code_search_repos.state = 'QUEUED' THEN code_search_repos.queued_at ELSE now() END`;
  }

  /** Branches moved: queued when the default branch is one of them. */
  async branchesMoved(tx: Db, repositoryId: string, branches: readonly string[]): Promise<void> {
    if (!this.config.CODE_SEARCH_ENABLED || branches.length === 0) return;
    const repo = await tx.repository.findUnique({ where: { id: repositoryId }, select: { defaultBranch: true } });
    if (repo && branches.includes(repo.defaultBranch)) await this.enqueue(tx, repositoryId);
  }
}
