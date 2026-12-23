import { Injectable } from '@nestjs/common';
import type { Db } from '../../core/prisma/prisma.service.js';
import type { CiState } from '../../generated/prisma/client.js';
import { NotificationWriter } from '../notifications/notification-writer.js';

/**
 * A run that ends in failure or error tells the person who pushed (or asked
 * for the re-run) and, for a pull request, its author (ADR-060 §13). The
 * title is the commit subject; job output never goes in.
 */
@Injectable()
export class CiNotifier {
  constructor(private readonly writer: NotificationWriter) {}

  async runFinished(tx: Db, runId: string, final: CiState): Promise<void> {
    if (final !== 'FAILURE' && final !== 'ERROR') return;
    const run = await tx.ciRun.findUniqueOrThrow({
      where: { id: runId },
      include: { repository: { include: { namespace: { select: { path: true } } } }, pullRequest: { select: { authorId: true } } },
    });
    const title = run.title || run.sha.slice(0, 7);
    await this.writer.ciRunFailed(tx, {
      repository: { id: run.repositoryId, label: `${run.repository.namespace.path}/${run.repository.slug}` },
      run: { id: run.id, number: run.number, branch: run.branch, title },
      recipients: [run.triggeredById, ...(run.pullRequest ? [run.pullRequest.authorId] : [])],
    });
  }
}
