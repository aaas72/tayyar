import { Injectable, UnprocessableEntityException } from '@nestjs/common';
import { extractMentions, MENTION_LIMIT, MENTIONABLE_LIMIT, type Mentionable } from '@tayyar/shared';
import type { Db } from '../../core/prisma/prisma.service.js';
import { IssueAccess } from '../issue-links/issue-access.js';
import { NotificationWriter } from '../notifications/notification-writer.js';
import type { ResourceGrant } from '../rbac/permission.guard.js';
import type { ResolvedRepository } from '../repositories/repository.resolver.js';

type Grant = ResourceGrant<ResolvedRepository>;

/** The issue or pull request a text belongs to. */
export type MentionThread = { kind: 'issue' | 'pull_request'; id: string; number: number; title: string };

/** Which text: the thread's own body, or a comment or review in it. */
export type MentionSource = { kind: 'body' } | { kind: 'issue_comment' | 'pr_comment' | 'review' | 'review_comment'; id: string };

export interface MentionWrite {
  thread: MentionThread;
  source: MentionSource;
  actor: { id: string; username: string };
  text: string;
}

/**
 * Mentions (ADR-070): who is named in a text, who is told, and who reads
 * along afterwards. Called inside the business transaction that saves the
 * text, so a refused text (too many names) saves nothing.
 */
@Injectable()
export class MentionService {
  constructor(
    private readonly access: IssueAccess,
    private readonly notifications: NotificationWriter,
  ) {}

  /** The names in a text; 422 too_many_mentions past the limit (§5). Call before writing anything. */
  check(text: string): string[] {
    const names = extractMentions(text);
    if (names.length > MENTION_LIMIT) throw new UnprocessableEntityException({ message: 'too_many_mentions', limit: MENTION_LIMIT });
    return names;
  }

  /**
   * Records the people named in the text who may read the repository and
   * were not named in this text before, and notifies them (§3, §4). Others
   * (unknown, inactive, no access, the author) are skipped without a word.
   * Returns the ids notified, so the caller can leave them out of its own
   * notification ("mentioned" wins over "commented").
   */
  async record(tx: Db, grant: Grant, w: MentionWrite): Promise<string[]> {
    const names = this.check(w.text);
    if (names.length === 0) return [];
    const users = await tx.user.findMany({ where: { username: { in: names }, status: 'ACTIVE', id: { not: w.actor.id } }, select: { id: true } });
    const readers = await this.access.readers(tx, grant.resource.ctx, users.map((u) => u.id));
    if (readers.length === 0) return [];
    const sourceId = w.source.kind === 'body' ? w.thread.id : w.source.id;
    const known = await tx.mention.findMany({ where: { sourceId, userId: { in: readers } }, select: { userId: true } });
    const fresh = readers.filter((id) => !known.some((k) => k.userId === id));
    if (fresh.length === 0) return [];
    const source = w.source;
    await tx.mention.createMany({
      data: fresh.map((userId) => ({
        userId,
        repositoryId: grant.resource.repository.id,
        issueId: w.thread.kind === 'issue' ? w.thread.id : null,
        pullRequestId: w.thread.kind === 'pull_request' ? w.thread.id : null,
        issueCommentId: source.kind === 'issue_comment' ? source.id : null,
        prCommentId: source.kind === 'pr_comment' ? source.id : null,
        reviewId: source.kind === 'review' ? source.id : null,
        reviewCommentId: source.kind === 'review_comment' ? source.id : null,
        sourceId,
      })),
      skipDuplicates: true,
    });
    const repository = { id: grant.resource.repository.id, label: grant.resource.label };
    const thread = { id: w.thread.id, number: w.thread.number, title: w.thread.title };
    if (w.thread.kind === 'issue') {
      await this.notifications.issue(tx, { type: 'issue.mentioned', repository, issue: thread, actor: w.actor, recipients: fresh });
    } else {
      await this.notifications.pullRequest(tx, { type: 'pull_request.mentioned', repository, pullRequest: thread, actor: w.actor, recipients: fresh });
    }
    return fresh;
  }

  /** Everyone named in the thread: participants from then on (§6). */
  async participants(db: Db, thread: { kind: 'issue' | 'pull_request'; id: string }): Promise<string[]> {
    const rows = await db.mention.findMany({
      where: thread.kind === 'issue' ? { issueId: thread.id } : { pullRequestId: thread.id },
      distinct: ['userId'],
      select: { userId: true },
    });
    return rows.map((r) => r.userId);
  }

  /**
   * Suggestions for `@` (ADR-070 §9): the repository owner, collaborators and
   * project members (people with a role here, as the collaborator list already
   * shows), active and still able to read; not system-only readers (ADMIN,
   * AUDITOR), not the person asking. Matched on the start of the username or
   * of any word of the display name, Turkish lower case.
   */
  async mentionable(db: Db, grant: Grant, viewerId: string, q: string): Promise<Mentionable[]> {
    const { ctx, repository } = grant.resource;
    const [members, projectMembers] = await Promise.all([
      db.repositoryMember.findMany({ where: { repositoryId: repository.id }, select: { userId: true } }),
      ctx.projectId ? db.projectMember.findMany({ where: { projectId: ctx.projectId }, select: { userId: true } }) : Promise.resolve([]),
    ]);
    const ids = new Set([...(ctx.ownerUserId ? [ctx.ownerUserId] : []), ...members.map((m) => m.userId), ...projectMembers.map((m) => m.userId)]);
    ids.delete(viewerId);
    if (ids.size === 0) return [];
    const needle = q.toLocaleLowerCase('tr');
    const users = await db.user.findMany({
      where: { id: { in: [...ids] }, status: 'ACTIVE' },
      select: { id: true, username: true, displayName: true, systemRole: true, status: true },
      orderBy: { username: 'asc' },
    });
    const out: Mentionable[] = [];
    for (const u of users) {
      if (out.length >= MENTIONABLE_LIMIT) break;
      const words = u.displayName.toLocaleLowerCase('tr').split(/\s+/);
      if (needle && !u.username.startsWith(needle) && !words.some((w) => w.startsWith(needle))) continue;
      if (!(await this.access.assignable(ctx, u))) continue;
      out.push({ username: u.username, displayName: u.displayName });
    }
    return out;
  }
}
