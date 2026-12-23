import { extractMentions } from '@tayyar/shared';
import { ForbiddenException, HttpException, HttpStatus, NotFoundException } from '@nestjs/common';
import { ISSUE_WRITES_PER_MINUTE, type Issue as IssueDto, type IssueCloseReason } from '@tayyar/shared';
import type { Db } from '../../core/prisma/prisma.service.js';
import type { Issue, Prisma } from '../../generated/prisma/client.js';
import { decide } from '../rbac/access-policy.js';
import type { ResourceGrant } from '../rbac/permission.guard.js';
import type { Permission } from '../rbac/permissions.js';
import type { ResolvedRepository } from '../repositories/repository.resolver.js';

export type Grant = ResourceGrant<ResolvedRepository>;

export const USER_REF = { select: { username: true, displayName: true } } as const;
export const WITH_RELATIONS = {
  author: USER_REF,
  closedBy: USER_REF,
  labels: { include: { label: { select: { name: true, color: true, description: true } } } },
  assignees: { include: { user: { select: { id: true, username: true, displayName: true, status: true, systemRole: true } } }, orderBy: { createdAt: 'asc' } },
} as const satisfies Prisma.IssueInclude;
export type IssueWithRelations = Prisma.IssueGetPayload<{ include: typeof WITH_RELATIONS }>;

export const reasonOf = (r: 'COMPLETED' | 'NOT_PLANNED' | null): IssueCloseReason | null => (r === null ? null : r === 'COMPLETED' ? 'completed' : 'not_planned');

/** Row → API shape. Labels by name; assignees in assignment order. */
export function toIssueDto(issue: IssueWithRelations): IssueDto {
  return {
    number: issue.number,
    title: issue.title,
    body: issue.body,
    // candidates; MentionsInterceptor keeps existing users (ADR-070 §8)
    mentions: extractMentions(issue.body),
    state: issue.state === 'OPEN' ? 'open' : 'closed',
    closeReason: reasonOf(issue.closeReason),
    author: issue.author,
    closedBy: issue.closedBy,
    closedAt: issue.closedAt?.toISOString() ?? null,
    commentCount: issue.commentCount,
    labels: issue.labels.map((l) => l.label).sort((a, b) => a.name.localeCompare(b.name, 'tr')),
    assignees: issue.assignees.map((a) => ({ username: a.user.username, displayName: a.user.displayName })),
    createdAt: issue.createdAt.toISOString(),
    updatedAt: issue.updatedAt.toISOString(),
  };
}

/** Label names compare like the database index, lower(name), which folds the dotted capital İ to i. */
const fold = (s: string) => s.replaceAll('İ', 'i').toLowerCase();
export const sameName = (a: string, b: string): boolean => fold(a) === fold(b);

export const has = (grant: Grant, permission: Permission): boolean => decide(grant.access, permission) === 'allow';

/** Row lock on the repository (against archive, delete, numbering); archived or deleted meanwhile = refused. */
export async function lockRepository(tx: Db, repositoryId: string): Promise<void> {
  const [row] = await tx.$queryRaw<{ is_archived: boolean }[]>`
    SELECT is_archived FROM repositories WHERE id = ${repositoryId}::uuid AND deleted_at IS NULL FOR UPDATE`;
  if (!row) throw new NotFoundException('not_found');
  if (row.is_archived) throw new ForbiddenException('repository_archived');
}

/**
 * Issue by number. A pull request with that number answers 404 with
 * `redirect: "pull"` so the UI can follow it (ADR-058 §2).
 */
export async function findIssue(db: Db, grant: Grant, number: number): Promise<Issue> {
  const repositoryId = grant.resource.repository.id;
  const issue = await db.issue.findUnique({ where: { repositoryId_number: { repositoryId, number } } });
  if (issue) return issue;
  if (await db.pullRequest.findUnique({ where: { repositoryId_number: { repositoryId, number } }, select: { id: true } })) {
    throw new NotFoundException({ statusCode: 404, error: 'Not Found', message: 'is_pull_request', redirect: 'pull' });
  }
  throw new NotFoundException('issue_not_found');
}

/**
 * ADR-058 §11: issues opened plus issue comments written by one user in
 * the last minute, across repositories. Counted from the tables, so it
 * holds across restarts (database time, like created_at).
 */
export async function assertIssueRate(tx: Db, userId: string): Promise<void> {
  const [row] = await tx.$queryRaw<{ n: number }[]>`
    SELECT ((SELECT count(*) FROM issues WHERE author_id = ${userId}::uuid AND created_at > now() - interval '1 minute')
          + (SELECT count(*) FROM issue_comments WHERE author_id = ${userId}::uuid AND created_at > now() - interval '1 minute'))::int AS n`;
  if ((row?.n ?? 0) >= ISSUE_WRITES_PER_MINUTE) {
    throw new HttpException({ statusCode: 429, error: 'Too Many Requests', message: 'issue_rate_limited' }, HttpStatus.TOO_MANY_REQUESTS);
  }
}
