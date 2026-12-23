import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  ACTIVITY_KINDS,
  ACTIVITY_TIME_ZONE,
  RECENT_ACTIVITY_LIMIT,
  activityRange,
  activityToday,
  type ActivityItem,
  type ActivityKind,
  type UserProfile,
} from '@tayyar/shared';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import type { AuthContext } from '../auth/auth.decorators.js';
import { readableRepositories } from '../repositories/visibility.js';

/** One contribution before it is counted or listed. */
interface Event {
  kind: ActivityKind;
  at: Date;
  repositoryId: string;
  pullId: string | null;
  refs: string[];
  reviewState: string | null;
}

const DAY_MS = 86_400_000;
const shortRef = (ref: string) => ref.replace(/^refs\/(heads|tags)\//, '');

/** Pushed ref names from the git.push audit metadata (refs: [{ ref, … }]). */
function pushedRefs(metadata: unknown): string[] {
  const refs = (metadata as { refs?: unknown } | null)?.refs;
  if (!Array.isArray(refs)) return [];
  return refs.flatMap((r) => (typeof (r as { ref?: unknown }).ref === 'string' ? [shortRef((r as { ref: string }).ref)] : []));
}

/**
 * User profile and contribution calendar (ADR-047): public fields of the
 * user and what they did in the repositories the viewer can read.
 */
@Injectable()
export class ProfileService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async profile(auth: AuthContext, username: string): Promise<UserProfile> {
    const user = await this.prisma.user.findUnique({ where: { username }, select: { id: true, username: true, displayName: true, createdAt: true } });
    if (!user) throw new NotFoundException('user_not_found');

    const { from, to } = activityRange(activityToday(this.clock.now()));
    const repos = await this.prisma.repository.findMany({ where: readableRepositories(auth), select: { id: true } });
    // A day of margin: events are bucketed by the company's date below, then cut at `from`.
    const since = new Date(Date.parse(`${from}T00:00:00Z`) - DAY_MS);
    const events = (await this.events(user.id, repos.map((r) => r.id), since)).filter((e) => activityToday(e.at) >= from);

    const perDay = new Map<string, number>();
    const byKind = Object.fromEntries(ACTIVITY_KINDS.map((k) => [k, 0])) as Record<ActivityKind, number>;
    for (const e of events) {
      const day = activityToday(e.at);
      perDay.set(day, (perDay.get(day) ?? 0) + 1);
      byKind[e.kind] += 1;
    }
    const recent = events.sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, RECENT_ACTIVITY_LIMIT);

    return {
      user: { username: user.username, displayName: user.displayName, joinedAt: user.createdAt.toISOString() },
      activity: {
        from,
        to,
        timeZone: ACTIVITY_TIME_ZONE,
        total: events.length,
        days: [...perDay].sort(([a], [b]) => a.localeCompare(b)).map(([date, count]) => ({ date, count })),
        byKind,
      },
      recent: await this.describe(recent),
    };
  }

  /** Every contribution of the user since `since` in the given repositories (ADR-047 §3). */
  private async events(userId: string, repositoryIds: string[], since: Date): Promise<Event[]> {
    if (repositoryIds.length === 0) return [];
    const inRepos = { in: repositoryIds };
    const ofPull = { repositoryId: inRepos };
    const [pushes, opened, merged, reviews, comments, lineComments, releases] = await Promise.all([
      // Web merges also write git.push (transport: web); they count as merges, not pushes.
      this.prisma.auditLog.findMany({
        where: {
          actorId: userId,
          action: 'git.push',
          occurredAt: { gte: since },
          repositoryId: inRepos,
          OR: [{ metadata: { path: ['transport'], equals: 'https' } }, { metadata: { path: ['transport'], equals: 'ssh' } }],
        },
        select: { occurredAt: true, repositoryId: true, metadata: true },
      }),
      this.prisma.pullRequest.findMany({ where: { authorId: userId, createdAt: { gte: since }, ...ofPull }, select: { id: true, createdAt: true, repositoryId: true } }),
      this.prisma.pullRequest.findMany({ where: { mergedById: userId, mergedAt: { gte: since }, ...ofPull }, select: { id: true, mergedAt: true, repositoryId: true } }),
      this.prisma.review.findMany({
        where: { reviewerId: userId, submittedAt: { gte: since }, pullRequest: ofPull },
        select: { submittedAt: true, state: true, pullRequest: { select: { id: true, repositoryId: true } } },
      }),
      this.prisma.prComment.findMany({
        where: { authorId: userId, deletedAt: null, createdAt: { gte: since }, pullRequest: ofPull },
        select: { createdAt: true, pullRequest: { select: { id: true, repositoryId: true } } },
      }),
      this.prisma.reviewComment.findMany({
        where: { authorId: userId, deletedAt: null, createdAt: { gte: since }, pullRequest: ofPull },
        select: { createdAt: true, pullRequest: { select: { id: true, repositoryId: true } } },
      }),
      this.prisma.release.findMany({ where: { authorId: userId, publishedAt: { gte: since }, repositoryId: inRepos }, select: { publishedAt: true, repositoryId: true, tagName: true } }),
    ]);
    const none = { pullId: null, refs: [], reviewState: null };
    return [
      ...pushes.map((p): Event => ({ ...none, kind: 'push', at: p.occurredAt, repositoryId: p.repositoryId!, refs: pushedRefs(p.metadata) })),
      ...opened.map((p): Event => ({ ...none, kind: 'pull_opened', at: p.createdAt, repositoryId: p.repositoryId, pullId: p.id })),
      ...merged.map((p): Event => ({ ...none, kind: 'pull_merged', at: p.mergedAt!, repositoryId: p.repositoryId, pullId: p.id })),
      ...reviews.map((r): Event => ({ ...none, kind: 'review', at: r.submittedAt, repositoryId: r.pullRequest.repositoryId, pullId: r.pullRequest.id, reviewState: r.state })),
      ...[...comments, ...lineComments].map((c): Event => ({ ...none, kind: 'comment', at: c.createdAt, repositoryId: c.pullRequest.repositoryId, pullId: c.pullRequest.id })),
      ...releases.map((r): Event => ({ ...none, kind: 'release', at: r.publishedAt!, repositoryId: r.repositoryId, refs: [r.tagName] })),
    ];
  }

  /** Names for the listed events: repository full name, pull request number and title. */
  private async describe(events: Event[]): Promise<ActivityItem[]> {
    if (events.length === 0) return [];
    const [repos, pulls] = await Promise.all([
      this.prisma.repository.findMany({ where: { id: { in: [...new Set(events.map((e) => e.repositoryId))] } }, select: { id: true, slug: true, namespace: { select: { path: true } } } }),
      this.prisma.pullRequest.findMany({ where: { id: { in: [...new Set(events.flatMap((e) => (e.pullId ? [e.pullId] : [])))] } }, select: { id: true, number: true, title: true } }),
    ]);
    const repoName = new Map(repos.map((r) => [r.id, `${r.namespace.path}/${r.slug}`]));
    const pull = new Map(pulls.map((p) => [p.id, { number: p.number, title: p.title }]));
    return events.map((e) => ({
      kind: e.kind,
      at: e.at.toISOString(),
      repository: repoName.get(e.repositoryId) ?? '',
      pull: e.pullId ? (pull.get(e.pullId) ?? null) : null,
      refs: e.refs,
      reviewState: e.reviewState,
    }));
  }
}
