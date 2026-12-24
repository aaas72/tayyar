import { z } from 'zod';
import { BranchNameSchema, OBJECT_ID_PATTERN } from './git.js';
import { CommitSchema, DiffSchema } from './history.js';
import { UsernameSchema } from './identity.js';
import type { Locale } from './locale.js';
import { ProtectionRoleSchema } from './protection.js';
import { SUGGESTION_BATCH_MAX, SUGGESTION_MESSAGE_MAX, SUGGESTION_RANGE_MAX } from './suggestion.js';

/** Pull requests (Phase 6, ADR-042). Limits from ADR-042 §12. */

export const PULL_TITLE_MAX = 256;
export const PULL_BODY_MAX = 65_536;
export const PULL_PAGE_SIZE = 25;
/** Commits listed for one pull request at most (the newest ones). */
export const PULL_COMMIT_LIMIT = 250;

export const PullTitleSchema = z.string().trim().min(1, 'title_required').max(PULL_TITLE_MAX);
export const PullBodySchema = z.string().max(PULL_BODY_MAX);

export const CreatePullRequestSchema = z
  .strictObject({
    title: PullTitleSchema,
    body: PullBodySchema.default(''),
    /** branch with the changes */
    source: BranchNameSchema,
    /** branch to merge into */
    target: BranchNameSchema,
    draft: z.boolean().default(false),
  })
  .refine((v) => v.source !== v.target, { message: 'pull_same_branch', path: ['target'] });
export type CreatePullRequest = z.input<typeof CreatePullRequestSchema>;

export const UpdatePullRequestSchema = z
  .strictObject({ title: PullTitleSchema.optional(), body: PullBodySchema.optional(), draft: z.boolean().optional() })
  .refine((v) => v.title !== undefined || v.body !== undefined || v.draft !== undefined, 'no_change_field');
export type UpdatePullRequest = z.input<typeof UpdatePullRequestSchema>;

export const PullStateSchema = z.enum(['open', 'closed', 'merged']);
export type PullState = z.infer<typeof PullStateSchema>;

export const PullListQuerySchema = z.strictObject({
  /** closed = closed and merged */
  state: z.enum(['open', 'closed', 'all']).default('open'),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});
export type PullListQuery = z.input<typeof PullListQuerySchema>;

export const PullNumberParamSchema = z.coerce.number().int().min(1).max(2_147_483_647);

export const UserRefSchema = z.object({ username: z.string(), displayName: z.string() });
export type UserRef = z.infer<typeof UserRefSchema>;

export const PullRequestSchema = z.object({
  number: z.number().int(),
  title: z.string(),
  body: z.string(),
  /** usernames of existing users mentioned in body, for links (ADR-070 §8) */
  mentions: z.array(z.string()),
  state: PullStateSchema,
  isDraft: z.boolean(),
  author: UserRefSchema,
  source: z.string(),
  target: z.string(),
  /** last known source commit (refs/pull/<number>/head) */
  headOid: z.string().regex(OBJECT_ID_PATTERN),
  /** merge base of head and target when head was recorded */
  baseOid: z.string().regex(OBJECT_ID_PATTERN),
  mergeMethod: z.enum(['merge', 'squash']).nullable(),
  mergeCommitOid: z.string().nullable(),
  mergedBy: UserRefSchema.nullable(),
  mergedAt: z.string().nullable(),
  closedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type PullRequest = z.infer<typeof PullRequestSchema>;

export const PullRequestListSchema = z.object({
  items: z.array(PullRequestSchema.omit({ body: true, mentions: true })),
  page: z.number().int(),
  pageSize: z.number().int(),
  total: z.number().int(),
  counts: z.object({ open: z.number().int(), closed: z.number().int() }),
});
export type PullRequestList = z.infer<typeof PullRequestListSchema>;

/** What the caller may do with this pull request; the UI mirrors it, the API decides again. */
export const PullViewerSchema = z.object({
  canEdit: z.boolean(),
  canClose: z.boolean(),
  canReopen: z.boolean(),
  canMerge: z.boolean(),
  canComment: z.boolean(),
  canRequestReviewers: z.boolean(),
  /** comment reviews and line comments (open pull requests) */
  canReview: z.boolean(),
  /** approve or request changes: review.approve and not the author (ADR-043 §6) */
  canApprove: z.boolean(),
  /** dismiss reviews, remove required reviewers or their mark (repository.settings) */
  canManageReviews: z.boolean(),
});
export type PullViewer = z.infer<typeof PullViewerSchema>;

/** Files whose owners are the same people (ADR-073 §6): one approval among them is enough. */
export const CodeOwnerGroupSchema = z.object({
  owners: z.array(z.string()),
  /** how many changed files, and the first few */
  files: z.number().int(),
  sample: z.array(z.string()),
});
export type CodeOwnerGroup = z.infer<typeof CodeOwnerGroupSchema>;

/**
 * Review requirements of the target's protection rules and the pull
 * request's required reviewers (ADR-043 §8-9). Only reviews by active users
 * who may still approve count; the author's never does.
 */
export const PullRequirementsSchema = z.object({
  /** rules covering the target; empty = not protected */
  patterns: z.array(z.string()),
  requiredApprovals: z.number().int(),
  /** usernames whose approval counts (on the current head when stale approvals are dismissed) */
  approvals: z.array(z.string()),
  /** standing change requests that block (blockOnChangesRequested) */
  changesRequestedBy: z.array(z.string()),
  /** required reviewers without a counting approval */
  pendingRequired: z.array(z.string()),
  /** lowest role that may merge into the target; null = not protected */
  mergeMinRole: ProtectionRoleSchema.nullable(),
  /** required checks (ADR-060 §10) and their latest state on the head commit; null = none yet */
  requiredChecks: z.array(z.object({ context: z.string(), state: z.enum(['pending', 'success', 'failure', 'error']).nullable() })),
  /** required checks that are not `success` on the head commit */
  missingChecks: z.array(z.string()),
  /** code owner approval (ADR-073 §6); null = the rule is off */
  codeOwners: z
    .object({
      /** owner groups without a counting approval */
      pending: z.array(CodeOwnerGroupSchema),
      /** the changes could not be checked (too many files): the merge waits */
      unavailable: z.enum(['too_many_files']).nullable(),
    })
    .nullable(),
  satisfied: z.boolean(),
});
export type PullRequirements = z.infer<typeof PullRequirementsSchema>;

/**
 * Computed on each detail request (ADR-042 §6), only for open pull
 * requests: `blocked` names why a merge cannot even be tried;
 * `requirements` = the reviews are not there yet (ADR-043 §9).
 */
export const PullMergeabilitySchema = z.object({
  status: z.enum(['mergeable', 'conflict', 'blocked']),
  reason: z.enum(['draft', 'archived', 'source_missing', 'target_missing', 'write_freeze', 'storage_full', 'requirements']).nullable(),
  /** conflicting paths (status conflict) */
  conflicts: z.array(z.string()),
  requirements: PullRequirementsSchema,
});
export type PullMergeability = z.infer<typeof PullMergeabilitySchema>;

export const MergeMethodSchema = z.enum(['merge', 'squash']);
export type MergeMethod = z.infer<typeof MergeMethodSchema>;

export const MergePullRequestSchema = z.strictObject({
  method: MergeMethodSchema,
  /** the head the user saw; 409 head_changed when the pull request moved since */
  expectedHeadOid: z.string().regex(OBJECT_ID_PATTERN),
  /** full commit message; defaults to defaultMergeMessage() */
  message: z.string().trim().min(1).max(PULL_BODY_MAX).optional(),
});
export type MergePullRequest = z.input<typeof MergePullRequestSchema>;

/** Commit message the platform writes unless the user edits it (ADR-042 §7). */
export function defaultMergeMessage(method: MergeMethod, pr: { number: number; title: string; source: string }, subjects: readonly string[] = []): string {
  if (method === 'merge') return `Merge pull request #${pr.number} from ${pr.source}\n\n${pr.title}`;
  const list = subjects.map((s) => `* ${s}`).join('\n');
  return list ? `${pr.title} (#${pr.number})\n\n${list}` : `${pr.title} (#${pr.number})`;
}

/** ADR-042 §9: reviewers per pull request */
export const PULL_REVIEWER_MAX = 10;
/** timeline items returned (the newest; older ones are reported as truncated) */
export const PULL_TIMELINE_LIMIT = 500;

/** A user's effective verdict: their latest review that is not a comment, unless dismissed (ADR-043 §6). */
export const ReviewVerdictSchema = z.enum(['approved', 'changes_requested', 'commented']);
export type ReviewVerdict = z.infer<typeof ReviewVerdictSchema>;

/**
 * Requested reviewers first (in request order), then everyone else who
 * reviewed. `verdictCommitOid` is the head the verdict was given on: an
 * approval on an older head may not count (dismissStaleApprovals).
 */
export const PullReviewerSchema = z.object({
  user: UserRefSchema,
  /** null = reviewed without being asked */
  requestedBy: UserRefSchema.nullable(),
  requestedAt: z.string().nullable(),
  /** must approve before a merge (ADR-043 §8) */
  required: z.boolean(),
  /** asked as a code owner (ADR-073 §5) */
  codeOwner: z.boolean(),
  verdict: ReviewVerdictSchema.nullable(),
  verdictCommitOid: z.string().nullable(),
});
export type PullReviewer = z.infer<typeof PullReviewerSchema>;

/**
 * The whole reviewer list; users not in it are removed. `required` names
 * the ones that must approve; it is a subset of `usernames`. Making a
 * reviewer required needs pull_request.create, undoing it repository.settings.
 */
export const SetReviewersSchema = z
  .strictObject({
    usernames: z
      .array(UsernameSchema)
      .max(PULL_REVIEWER_MAX)
      .transform((names) => [...new Set(names)]),
    required: z
      .array(UsernameSchema)
      .max(PULL_REVIEWER_MAX)
      .default([])
      .transform((names) => [...new Set(names)]),
  })
  .refine((v) => v.required.every((u) => v.usernames.includes(u)), { message: 'reviewer_required_not_listed', path: ['required'] });
export type SetReviewers = z.input<typeof SetReviewersSchema>;

export const CommentBodySchema = z.strictObject({
  body: z
    .string()
    .max(PULL_BODY_MAX)
    .refine((b) => b.trim().length > 0, 'comment_empty'),
});
export type CommentBody = z.infer<typeof CommentBodySchema>;

export const PullCommentSchema = z.object({
  id: z.string(),
  author: UserRefSchema,
  /** empty once deleted */
  body: z.string(),
  /** usernames of existing users mentioned in body, for links (ADR-070 §8) */
  mentions: z.array(z.string()),
  deleted: z.boolean(),
  createdAt: z.string(),
  editedAt: z.string().nullable(),
  viewer: z.object({ canEdit: z.boolean(), canDelete: z.boolean() }),
});
export type PullComment = z.infer<typeof PullCommentSchema>;

export const PullEventTypeSchema = z.enum([
  'opened',
  'pushed',
  'title_changed',
  'ready_for_review',
  'converted_to_draft',
  'review_requested',
  'review_request_removed',
  'closed',
  'reopened',
  'merged',
  'branch_deleted',
  'branch_restored',
  'review_dismissed',
  /** ADR-072 §7: metadata { commit, count } */
  'suggestions_applied',
  /** ADR-073 §5: metadata { reviewers: string[] } */
  'code_owners_requested',
]);
export type PullEventType = z.infer<typeof PullEventTypeSchema>;

export const PullEventSchema = z.object({
  id: z.string(),
  type: PullEventTypeSchema,
  /** null = the platform */
  actor: UserRefSchema.nullable(),
  /** oids, branch names, titles, reviewer username: shown as text */
  metadata: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
});
export type PullEvent = z.infer<typeof PullEventSchema>;

// --- reviews and line comments (Phase 7, ADR-043 §6-14) -----------------------

/** Line comments sent with one review at most. */
export const REVIEW_COMMENT_BATCH_MAX = 50;
/** Line comments per pull request at most (replies included). */
export const REVIEW_COMMENTS_PER_PULL_MAX = 1_000;

export const DiffSideSchema = z.enum(['old', 'new']);
export type DiffSide = z.infer<typeof DiffSideSchema>;

export const ReviewStateSchema = z.enum(['approved', 'changes_requested', 'commented', 'dismissed']);
export type ReviewState = z.infer<typeof ReviewStateSchema>;

export const ReviewActionSchema = z.enum(['approve', 'request_changes', 'comment']);
export type ReviewAction = z.infer<typeof ReviewActionSchema>;

const CommentTextSchema = z
  .string()
  .max(PULL_BODY_MAX)
  .refine((b) => b.trim().length > 0, 'comment_empty');

/**
 * A line comment as sent with a review: on `line` of `path` on one side of
 * the pull request diff, or on the range `startLine`–`line` (ADR-072 §1).
 */
export const NewLineCommentSchema = z
  .strictObject({
    path: z.string().min(1).max(4096),
    side: DiffSideSchema,
    line: z.number().int().min(1).max(100_000_000),
    startLine: z.number().int().min(1).max(100_000_000).optional(),
    body: CommentTextSchema,
  })
  .refine((c) => c.startLine === undefined || (c.startLine < c.line && c.line - c.startLine < SUGGESTION_RANGE_MAX), {
    message: 'line_range_invalid',
    path: ['startLine'],
  });
export type NewLineComment = z.infer<typeof NewLineCommentSchema>;

/**
 * POST …/reviews. A comment or a change request needs text or line
 * comments; an approval may be empty.
 */
export const SubmitReviewSchema = z
  .strictObject({
    action: ReviewActionSchema,
    body: z.string().max(PULL_BODY_MAX).default(''),
    expectedHeadOid: z.string().regex(OBJECT_ID_PATTERN),
    comments: z.array(NewLineCommentSchema).max(REVIEW_COMMENT_BATCH_MAX).default([]),
  })
  .refine((v) => v.action === 'approve' || v.body.trim().length > 0 || v.comments.length > 0, { message: 'review_empty', path: ['body'] });
export type SubmitReview = z.input<typeof SubmitReviewSchema>;

/** `message`, not `reason`: a `reason` field is an ADMIN override reason to the permission guard. */
export const DismissReviewSchema = z.strictObject({ message: z.string().trim().min(1).max(1000) });
export type DismissReview = z.infer<typeof DismissReviewSchema>;

export const ResolveThreadSchema = z.strictObject({ resolved: z.boolean() });

export const PullLineCommentSchema = z.object({
  id: z.string(),
  author: UserRefSchema,
  /** empty once deleted */
  body: z.string(),
  /** usernames of existing users mentioned in body, for links (ADR-070 §8) */
  mentions: z.array(z.string()),
  deleted: z.boolean(),
  createdAt: z.string(),
  editedAt: z.string().nullable(),
  /** the suggestion block in body (ADR-072 §2–7), null when there is none */
  suggestion: z
    .object({
      /**
       * open: can be applied (if viewer.canApply); outdated: the lines changed since;
       * applied: done; many: more than one block; old_side: on removed lines;
       * closed: the pull request is not open
       */
      state: z.enum(['open', 'outdated', 'applied', 'many', 'old_side', 'closed']),
      applied: z.object({ commit: z.string(), by: UserRefSchema.nullable(), at: z.string() }).nullable(),
      viewer: z.object({ canApply: z.boolean() }),
    })
    .nullable(),
  viewer: z.object({ canEdit: z.boolean(), canDelete: z.boolean() }),
});
export type PullLineComment = z.infer<typeof PullLineCommentSchema>;

/**
 * A conversation on one diff line: the root comment and its replies. The
 * position is computed on read (ADR-043 §11): `line` is where the commented
 * line is in the diff now, null when it changed or the file is gone
 * (`outdated`); `originalLine` is where it was written.
 */
export const PullThreadSchema = z.object({
  id: z.string(),
  reviewId: z.string(),
  path: z.string(),
  side: DiffSideSchema,
  /** first line of a range (ADR-072 §1), null for one line */
  originalStartLine: z.number().int().nullable(),
  originalLine: z.number().int(),
  /** current position of the range start; null with `line` when outdated */
  startLine: z.number().int().nullable(),
  line: z.number().int().nullable(),
  outdated: z.boolean(),
  commitOid: z.string(),
  /**
   * diff lines ending at the commented line, prefixed with " ", "+" or "-":
   * the whole range and up to 3 lines before it (one line: up to 4 lines)
   */
  diffHunk: z.string(),
  resolved: z.boolean(),
  resolvedBy: UserRefSchema.nullable(),
  comments: z.array(PullLineCommentSchema),
  viewer: z.object({ canReply: z.boolean(), canResolve: z.boolean() }),
});
export type PullThread = z.infer<typeof PullThreadSchema>;

/** POST …/pulls/:number/suggestions/apply (ADR-072 §4). */
export const ApplySuggestionsSchema = z.strictObject({
  comments: z
    .array(z.uuid())
    .min(1)
    .max(SUGGESTION_BATCH_MAX)
    .refine((ids) => new Set(ids).size === ids.length, 'duplicate'),
  /** first line of the commit message; default "Apply suggestion" / "Apply n suggestions" */
  message: z.string().trim().min(1).max(SUGGESTION_MESSAGE_MAX).optional(),
  expectedHeadOid: z.string().regex(OBJECT_ID_PATTERN),
});
export type ApplySuggestions = z.infer<typeof ApplySuggestionsSchema>;

export const ApplySuggestionsResponseSchema = z.object({ commit: z.string(), applied: z.number().int() });
export type ApplySuggestionsResponse = z.infer<typeof ApplySuggestionsResponseSchema>;

/** Default commit message (ADR-072 §4), in the language of the person applying. */
export const suggestionMessage = (count: number, locale: Locale = 'tr'): string =>
  locale === 'en' ? (count === 1 ? 'Apply suggestion' : `Apply ${count} suggestions`) : count === 1 ? 'Öneri uygulandı' : `${count} öneri uygulandı`;

export const PullThreadListSchema = z.object({ threads: z.array(PullThreadSchema) });
export type PullThreadList = z.infer<typeof PullThreadListSchema>;

export const PullReviewSchema = z.object({
  id: z.string(),
  reviewer: UserRefSchema,
  state: ReviewStateSchema,
  body: z.string(),
  /** usernames of existing users mentioned in body, for links (ADR-070 §8) */
  mentions: z.array(z.string()),
  /** head the review was given on */
  commitOid: z.string(),
  submittedAt: z.string(),
  /** by null = the platform (stale approval) */
  dismissal: z.object({ by: UserRefSchema.nullable(), reason: z.string(), at: z.string() }).nullable(),
  viewer: z.object({ canDismiss: z.boolean() }),
});
export type PullReview = z.infer<typeof PullReviewSchema>;

export const PullTimelineItemSchema = z.discriminatedUnion('kind', [
  PullEventSchema.extend({ kind: z.literal('event') }),
  PullCommentSchema.extend({ kind: z.literal('comment') }),
  /** with the threads it started; reviews holding only replies are left out */
  PullReviewSchema.extend({ kind: z.literal('review'), threads: z.array(PullThreadSchema) }),
]);
export type PullTimelineItem = z.infer<typeof PullTimelineItemSchema>;

/** Oldest first; `truncated` = older items were left out. */
export const PullTimelineSchema = z.object({
  items: z.array(PullTimelineItemSchema),
  truncated: z.boolean(),
});
export type PullTimeline = z.infer<typeof PullTimelineSchema>;

export const PullRequestDetailSchema = PullRequestSchema.extend({
  /** branches as they are now; false = deleted */
  sourceExists: z.boolean(),
  targetExists: z.boolean(),
  /** commits in head that are not in the target (at most PULL_COMMIT_LIMIT counted exactly) */
  commitCount: z.number().int(),
  /** null unless open */
  mergeability: PullMergeabilitySchema.nullable(),
  reviewers: z.array(PullReviewerSchema),
  viewer: PullViewerSchema,
});
export type PullRequestDetail = z.infer<typeof PullRequestDetailSchema>;

export const PullCommitsSchema = z.object({
  /** oldest first */
  commits: z.array(CommitSchema),
  truncated: z.boolean(),
});
export type PullCommits = z.infer<typeof PullCommitsSchema>;

export const PullFilesSchema = z.object({ baseOid: z.string(), headOid: z.string(), diff: DiffSchema });
export type PullFiles = z.infer<typeof PullFilesSchema>;

/** The changed files of a pull request and their owners (ADR-073 §7–8), from the target branch's CODEOWNERS. */
export const PullCodeOwnersSchema = z.object({
  /** the CODEOWNERS file read, on the target branch; null = none */
  source: z.object({ path: z.string(), commit: z.string() }).nullable(),
  files: z.array(
    z.object({
      path: z.string(),
      /** owners who may review, in file order; approved = their approval counts now */
      owners: z.array(z.object({ username: z.string(), approved: z.boolean() })),
    }),
  ),
  /** more changed files than are checked (CODE_OWNERS_FILES_MAX) */
  truncated: z.boolean(),
});
export type PullCodeOwners = z.infer<typeof PullCodeOwnersSchema>;

/** Changed files checked against CODEOWNERS at most (ADR-073 §10). */
export const CODE_OWNERS_FILES_MAX = 3_000;
