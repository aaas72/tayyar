import type { PullReviewer, ReviewState, ReviewVerdict } from '@tayyar/shared';
import type { Db } from '../../core/prisma/prisma.service.js';
import type { ReviewState as DbReviewState } from '../../generated/prisma/client.js';

const USER_REF = { select: { username: true, displayName: true } } as const;

export const REVIEW_STATE: Record<DbReviewState, ReviewState> = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes_requested',
  COMMENTED: 'commented',
  DISMISSED: 'dismissed',
};

export interface Verdict {
  userId: string;
  user: { username: string; displayName: string };
  /** null = only dismissed reviews */
  verdict: ReviewVerdict | null;
  /** the review that gives the verdict (approval or change request); null for comments */
  reviewId: string | null;
  commitSha: string | null;
  firstReviewAt: Date;
}

/**
 * Each reviewer's effective verdict (ADR-043 §6): their latest review that
 * approves, requests changes or was dismissed. A dismissal cancels the
 * verdict; a user with only comments has `commented`.
 */
export async function verdictsOf(db: Db, pullRequestId: string): Promise<Map<string, Verdict>> {
  const reviews = await db.review.findMany({
    where: { pullRequestId },
    select: { id: true, reviewerId: true, state: true, commitSha: true, submittedAt: true, reviewer: USER_REF },
    orderBy: [{ submittedAt: 'asc' }, { id: 'asc' }],
  });
  const out = new Map<string, Verdict>();
  for (const r of reviews) {
    const v = out.get(r.reviewerId) ?? { userId: r.reviewerId, user: r.reviewer, verdict: null, reviewId: null, commitSha: null, firstReviewAt: r.submittedAt };
    if (r.state === 'APPROVED' || r.state === 'CHANGES_REQUESTED') {
      Object.assign(v, { verdict: REVIEW_STATE[r.state], reviewId: r.id, commitSha: r.commitSha });
    } else if (r.state === 'DISMISSED') {
      Object.assign(v, { verdict: null, reviewId: null, commitSha: null });
    } else if (v.verdict === null) {
      v.verdict = 'commented';
    }
    out.set(r.reviewerId, v);
  }
  // A comment after a dismissal leaves `commented`; a dismissal after comments leaves null.
  return out;
}

/** Requested reviewers in request order (one request: by username), then the others who reviewed. */
export async function reviewersOf(db: Db, pr: { id: string; authorId: string }): Promise<PullReviewer[]> {
  const pullRequestId = pr.id;
  const [rows, verdicts] = await Promise.all([
    db.pullRequestReviewer.findMany({
      where: { pullRequestId },
      include: { user: USER_REF, requestedBy: USER_REF },
      orderBy: [{ createdAt: 'asc' }, { user: { username: 'asc' } }],
    }),
    verdictsOf(db, pullRequestId),
  ]);
  const requested = rows.map((r): PullReviewer => {
    const v = verdicts.get(r.userId);
    return {
      user: r.user,
      requestedBy: r.requestedBy,
      requestedAt: r.createdAt.toISOString(),
      required: r.isRequired,
      codeOwner: r.isCodeOwner,
      verdict: v?.verdict ?? null,
      verdictCommitOid: v?.verdict && v.verdict !== 'commented' ? v.commitSha : null,
    };
  });
  const others = [...verdicts.values()]
    // The author's own comment reviews do not make them a reviewer.
    .filter((v) => v.verdict !== null && v.userId !== pr.authorId && !rows.some((r) => r.userId === v.userId))
    .sort((a, b) => a.firstReviewAt.getTime() - b.firstReviewAt.getTime() || a.user.username.localeCompare(b.user.username))
    .map(
      (v): PullReviewer => ({
        user: v.user,
        requestedBy: null,
        requestedAt: null,
        required: false,
        codeOwner: false,
        verdict: v.verdict,
        verdictCommitOid: v.verdict !== 'commented' ? v.commitSha : null,
      }),
    );
  return [...requested, ...others];
}
