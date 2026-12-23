import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type { Db } from '../../core/prisma/prisma.service.js';

/**
 * Tags of published releases (ADR-044 §2): no one moves or deletes them,
 * whether by push or through the API. Plain function on a Db so the push
 * policy can use it without depending on the releases module.
 */
export async function publishedReleaseTags(db: Db, repositoryId: string, names: readonly string[]): Promise<Set<string>> {
  if (names.length === 0) return new Set();
  const rows = await db.release.findMany({
    where: { repositoryId, isDraft: false, tagName: { in: [...names] } },
    select: { tagName: true },
  });
  return new Set(rows.map((r) => r.tagName));
}

/**
 * Row lock on the repository for tag and release writes, like branch writes
 * take it (ADR-044 §5); archived or deleted meanwhile = refused like the
 * guard would.
 */
export async function lockRepository(tx: Db, repositoryId: string): Promise<void> {
  const [row] = await tx.$queryRaw<{ is_archived: boolean }[]>`
    SELECT is_archived FROM repositories WHERE id = ${repositoryId}::uuid AND deleted_at IS NULL FOR UPDATE`;
  if (!row) throw new NotFoundException('not_found');
  if (row.is_archived) throw new ForbiddenException('repository_archived');
}
