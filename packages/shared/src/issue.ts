import { z } from 'zod';
import { UsernameSchema } from './identity.js';
import type { Locale } from './locale.js';
import { PullCommentSchema, PullStateSchema, UserRefSchema } from './pull.js';

/** Issues (Phase 11, ADR-058). Limits from ADR-058 §4, §5, §11. */

export const ISSUE_TITLE_MAX = 256;
export const ISSUE_BODY_MAX = 65_536;
export const ISSUE_PAGE_SIZE = 25;
export const ISSUE_LABEL_MAX = 20;
export const ISSUE_ASSIGNEE_MAX = 10;
export const LABEL_NAME_MAX = 50;
export const LABEL_DESCRIPTION_MAX = 100;
/** Issues opened plus issue comments written per user and minute (ADR-058 §11). */
export const ISSUE_WRITES_PER_MINUTE = 30;
/** Timeline items returned at most (the newest). */
export const ISSUE_TIMELINE_LIMIT = 500;
/** Text search needs this many characters (ILIKE, ADR-058 §10). */
export const ISSUE_QUERY_MIN = 2;

export const IssueTitleSchema = z.string().trim().min(1, 'title_required').max(ISSUE_TITLE_MAX);
export const IssueBodySchema = z.string().max(ISSUE_BODY_MAX);

// --- labels ---------------------------------------------------------------------

export const LabelNameSchema = z.string().trim().min(1, 'label_name_required').max(LABEL_NAME_MAX);
export const LabelColorSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^#[0-9a-f]{6}$/, 'label_color_invalid');
export const LabelDescriptionSchema = z.string().trim().max(LABEL_DESCRIPTION_MAX);

export interface SuggestedLabel {
  readonly name: string;
  readonly color: string;
  readonly description: string;
}

const SUGGESTED_LABEL_SETS: Record<Locale, readonly SuggestedLabel[]> = {
  tr: [
    { name: 'hata', color: '#d73a4a', description: 'Beklendiği gibi çalışmayan bir şey' },
    { name: 'iyileştirme', color: '#a2eeef', description: 'Yeni özellik veya istek' },
    { name: 'soru', color: '#d876e3', description: 'Bilgi isteniyor' },
    { name: 'belgeler', color: '#0075ca', description: 'Belgelerde iyileştirme veya ekleme' },
  ],
  en: [
    { name: 'bug', color: '#d73a4a', description: "Something isn't working" },
    { name: 'enhancement', color: '#a2eeef', description: 'New feature or request' },
    { name: 'question', color: '#d876e3', description: 'Further information is requested' },
    { name: 'documentation', color: '#0075ca', description: 'Improvements or additions to documentation' },
  ],
};

/** "Add the suggested labels" (ADR-058 §4), named in the language of the person adding them. */
export const suggestedLabels = (locale: Locale = 'tr'): readonly SuggestedLabel[] => SUGGESTED_LABEL_SETS[locale];

/** The Turkish set (the default language). */
export const SUGGESTED_LABELS = suggestedLabels('tr');

export const CreateLabelSchema = z.strictObject({
  name: LabelNameSchema,
  color: LabelColorSchema,
  description: LabelDescriptionSchema.default(''),
});
export type CreateLabel = z.input<typeof CreateLabelSchema>;

export const UpdateLabelSchema = z
  .strictObject({ name: LabelNameSchema.optional(), color: LabelColorSchema.optional(), description: LabelDescriptionSchema.optional() })
  .refine((v) => v.name !== undefined || v.color !== undefined || v.description !== undefined, 'no_change_field');
export type UpdateLabel = z.input<typeof UpdateLabelSchema>;

/** Label on an issue: what the list and the detail show. */
export const LabelRefSchema = z.object({ name: z.string(), color: z.string(), description: z.string() });
export type LabelRef = z.infer<typeof LabelRefSchema>;

export const LabelSchema = LabelRefSchema.extend({
  id: z.string(),
  /** open issues carrying it */
  openIssues: z.number().int(),
});
export type Label = z.infer<typeof LabelSchema>;

export const LabelListSchema = z.object({
  items: z.array(LabelSchema),
  /** repository.settings and not archived */
  canManage: z.boolean(),
});
export type LabelList = z.infer<typeof LabelListSchema>;

// --- issues ---------------------------------------------------------------------

export const IssueStateSchema = z.enum(['open', 'closed']);
export type IssueState = z.infer<typeof IssueStateSchema>;

export const IssueCloseReasonSchema = z.enum(['completed', 'not_planned']);
export type IssueCloseReason = z.infer<typeof IssueCloseReasonSchema>;

export const IssueSortSchema = z.enum(['newest', 'oldest', 'updated', 'comments']);
export type IssueSort = z.infer<typeof IssueSortSchema>;

const commaList = (item: typeof LabelNameSchema, max: number) =>
  z
    .string()
    .max(4_000)
    .transform((s) => [...new Set(s.split(',').map((x) => x.trim()).filter(Boolean))])
    .pipe(z.array(item).max(max));

export const IssueListQuerySchema = z.strictObject({
  state: z.enum(['open', 'closed', 'all']).default('open'),
  /** comma-separated label names; an issue must carry all of them */
  labels: commaList(LabelNameSchema, ISSUE_LABEL_MAX).optional(),
  /** username, or "none" for issues without assignees */
  assignee: z.union([z.literal('none'), UsernameSchema]).optional(),
  author: UsernameSchema.optional(),
  /** text in the title */
  q: z.string().trim().min(ISSUE_QUERY_MIN, 'issue_query_too_short').max(100).optional(),
  sort: IssueSortSchema.default('newest'),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});
export type IssueListQuery = z.input<typeof IssueListQuerySchema>;

export const CreateIssueSchema = z.strictObject({
  title: IssueTitleSchema,
  body: IssueBodySchema.default(''),
  /** need issue.triage when not empty */
  labels: z.array(LabelNameSchema).max(ISSUE_LABEL_MAX).default([]),
  assignees: z.array(UsernameSchema).max(ISSUE_ASSIGNEE_MAX).default([]),
});
export type CreateIssue = z.input<typeof CreateIssueSchema>;

export const UpdateIssueSchema = z
  .strictObject({ title: IssueTitleSchema.optional(), body: IssueBodySchema.optional() })
  .refine((v) => v.title !== undefined || v.body !== undefined, 'no_change_field');
export type UpdateIssue = z.input<typeof UpdateIssueSchema>;

/** `closeReason`, not `reason`: that body field is the ADMIN override reason (permission guard). */
export const CloseIssueSchema = z.strictObject({ closeReason: IssueCloseReasonSchema.default('completed') });
export type CloseIssue = z.input<typeof CloseIssueSchema>;

/** The whole label list of an issue; names not in it are removed. */
export const SetIssueLabelsSchema = z.strictObject({
  labels: z
    .array(LabelNameSchema)
    .max(ISSUE_LABEL_MAX)
    .transform((names) => [...new Map(names.map((n) => [n.toLowerCase(), n])).values()]),
});
export type SetIssueLabels = z.input<typeof SetIssueLabelsSchema>;

/** The whole assignee list of an issue. */
export const SetIssueAssigneesSchema = z.strictObject({
  usernames: z
    .array(UsernameSchema)
    .max(ISSUE_ASSIGNEE_MAX)
    .transform((names) => [...new Set(names)]),
});
export type SetIssueAssignees = z.input<typeof SetIssueAssigneesSchema>;

export const IssueSchema = z.object({
  number: z.number().int(),
  title: z.string(),
  body: z.string(),
  /** usernames of existing users mentioned in body, for links (ADR-070 §8) */
  mentions: z.array(z.string()),
  state: IssueStateSchema,
  closeReason: IssueCloseReasonSchema.nullable(),
  author: UserRefSchema,
  closedBy: UserRefSchema.nullable(),
  closedAt: z.string().nullable(),
  commentCount: z.number().int(),
  labels: z.array(LabelRefSchema),
  assignees: z.array(UserRefSchema),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Issue = z.infer<typeof IssueSchema>;

export const IssueListSchema = z.object({
  items: z.array(IssueSchema.omit({ body: true, mentions: true })),
  page: z.number().int(),
  pageSize: z.number().int(),
  total: z.number().int(),
  /** with the other filters applied */
  counts: z.object({ open: z.number().int(), closed: z.number().int() }),
});
export type IssueList = z.infer<typeof IssueListSchema>;

/** What the caller may do with this issue; the UI mirrors it, the API decides again. */
export const IssueViewerSchema = z.object({
  canEdit: z.boolean(),
  canClose: z.boolean(),
  canReopen: z.boolean(),
  canComment: z.boolean(),
  /** labels and assignees */
  canTriage: z.boolean(),
});
export type IssueViewer = z.infer<typeof IssueViewerSchema>;

export const IssueAssigneeSchema = UserRefSchema.extend({
  /** false: suspended or no longer able to read the repository (ADR-058 §5) */
  active: z.boolean(),
});
export type IssueAssignee = z.infer<typeof IssueAssigneeSchema>;

export const IssueDetailSchema = IssueSchema.extend({
  assignees: z.array(IssueAssigneeSchema),
  /** pull requests whose description closes this issue */
  pullRequests: z.array(z.object({ number: z.number().int(), title: z.string(), state: PullStateSchema })),
  viewer: IssueViewerSchema,
});
export type IssueDetail = z.infer<typeof IssueDetailSchema>;

export const IssueCommentSchema = PullCommentSchema;
export type IssueComment = z.infer<typeof IssueCommentSchema>;

export const IssueEventTypeSchema = z.enum([
  'closed',
  'reopened',
  'title_changed',
  'labeled',
  'unlabeled',
  'assigned',
  'unassigned',
  'referenced',
  'closed_by_pull_request',
]);
export type IssueEventType = z.infer<typeof IssueEventTypeSchema>;

export const IssueTimelineItemSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('event'),
    id: z.string(),
    type: IssueEventTypeSchema,
    /** null = the platform */
    actor: UserRefSchema.nullable(),
    /** label name, titles, username, pull request number, reason: shown as text */
    metadata: z.record(z.string(), z.unknown()),
    createdAt: z.string(),
  }),
  IssueCommentSchema.extend({ kind: z.literal('comment') }),
]);
export type IssueTimelineItem = z.infer<typeof IssueTimelineItemSchema>;

export const IssueTimelineSchema = z.object({ items: z.array(IssueTimelineItemSchema), truncated: z.boolean() });
export type IssueTimeline = z.infer<typeof IssueTimelineSchema>;

// --- the caller's issues across repositories (dashboard) ------------------------

export const UserIssuesQuerySchema = z.strictObject({
  filter: z.enum(['assigned', 'created']).default('assigned'),
  state: z.enum(['open', 'closed']).default('open'),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});
export type UserIssuesQuery = z.input<typeof UserIssuesQuerySchema>;

export const UserIssueListSchema = z.object({
  items: z.array(IssueSchema.omit({ body: true, mentions: true }).extend({ repository: z.string() })),
  page: z.number().int(),
  pageSize: z.number().int(),
  total: z.number().int(),
});
export type UserIssueList = z.infer<typeof UserIssueListSchema>;

// --- references in Markdown (ADR-058 §6) ----------------------------------------

const CLOSING = /(?<![\p{L}\p{N}_/])(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?|kapatır)\s*:?\s+#(\d{1,10})(?![\p{L}\p{N}_])/giu;

/** Markdown without fenced code blocks and inline code: references there do not count. */
export function stripCode(markdown: string): string {
  return markdown
    .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[`~]*[ \t]*$|(?![\s\S]))/gm, '')
    .replace(/(`+)[\s\S]*?\1/g, '');
}

/**
 * Issue numbers a pull request description closes: `closes #N`, `fixes #N`,
 * `resolves #N` (any tense, any case) and `kapatır #N`. One keyword per
 * number; text in code does not count. Sorted, without duplicates.
 */
export function closingIssueNumbers(markdown: string): number[] {
  const found = new Set<number>();
  for (const m of stripCode(markdown).matchAll(CLOSING)) {
    const n = Number(m[1]);
    if (Number.isSafeInteger(n) && n >= 1 && n <= 2_147_483_647) found.add(n);
  }
  return [...found].sort((a, b) => a - b);
}
