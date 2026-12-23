import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import type { Db } from '../../core/prisma/prisma.service.js';

/**
 * Queues a repository for a dependency scan (ADR-074 §4), inside the
 * caller's transaction, like the code search queue (ADR-068 §3).
 */
@Injectable()
export class DependencyScanTrigger {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  async enqueue(tx: Db, repositoryId: string): Promise<void> {
    if (!this.config.DEPENDENCY_SCAN_ENABLED) return;
    await tx.$executeRaw`
      INSERT INTO dependency_scan_repos (repository_id, state, queued_at)
      VALUES (${repositoryId}::uuid, 'QUEUED', now())
      ON CONFLICT (repository_id) DO UPDATE
        SET state = 'QUEUED',
            queued_at = CASE WHEN dependency_scan_repos.state = 'QUEUED' THEN dependency_scan_repos.queued_at ELSE now() END`;
  }

  /** Branches moved: queued when the default branch is one of them. */
  async branchesMoved(tx: Db, repositoryId: string, branches: readonly string[]): Promise<void> {
    if (!this.config.DEPENDENCY_SCAN_ENABLED || branches.length === 0) return;
    const repo = await tx.repository.findUnique({ where: { id: repositoryId }, select: { defaultBranch: true } });
    if (repo && branches.includes(repo.defaultBranch)) await this.enqueue(tx, repositoryId);
  }
}
