import { z } from 'zod';

/**
 * User profile and contribution calendar (ADR-047). Only public fields;
 * activity counts come from repositories the viewer can read.
 */

/** Days of the calendar: 53 weeks starting on a Monday, today included (§5). */
export const ACTIVITY_WEEKS = 53;
/** Calendar days are split in the company's time zone (§5). */
export const ACTIVITY_TIME_ZONE = 'Europe/Istanbul';
/** Newest events listed on the profile (§6). */
export const RECENT_ACTIVITY_LIMIT = 20;

export const ACTIVITY_KINDS = ['push', 'pull_opened', 'pull_merged', 'review', 'comment', 'release'] as const;
export const ActivityKindSchema = z.enum(ACTIVITY_KINDS);
export type ActivityKind = z.infer<typeof ActivityKindSchema>;

const DateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const ActivityDaySchema = z.object({ date: DateOnly, count: z.number().int().positive() });
export type ActivityDay = z.infer<typeof ActivityDaySchema>;

export const ActivityItemSchema = z.object({
  kind: ActivityKindSchema,
  at: z.string(),
  repository: z.string(),
  /** Pull request number and title (pull_opened, pull_merged, review, comment) */
  pull: z.object({ number: z.number().int(), title: z.string() }).nullable(),
  /** Branch or tag names of a push (refs/heads/, refs/tags/ stripped), the tag of a release */
  refs: z.array(z.string()),
  /** Review verdict (APPROVED, CHANGES_REQUESTED, COMMENTED) */
  reviewState: z.string().nullable(),
});
export type ActivityItem = z.infer<typeof ActivityItemSchema>;

export const UserProfileSchema = z.object({
  user: z.object({ username: z.string(), displayName: z.string(), joinedAt: z.string() }),
  activity: z.object({
    from: DateOnly,
    to: DateOnly,
    timeZone: z.string(),
    total: z.number().int().nonnegative(),
    days: z.array(ActivityDaySchema),
    byKind: z.record(ActivityKindSchema, z.number().int().nonnegative()),
  }),
  recent: z.array(ActivityItemSchema),
});
export type UserProfile = z.infer<typeof UserProfileSchema>;

/**
 * The calendar's first and last day for a given "today" (YYYY-MM-DD in the
 * company time zone): the Monday ACTIVITY_WEEKS - 1 weeks before this week's
 * Monday, and today.
 */
export function activityRange(today: string): { from: string; to: string } {
  const d = new Date(`${today}T00:00:00Z`);
  const sinceMonday = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - sinceMonday - (ACTIVITY_WEEKS - 1) * 7);
  return { from: d.toISOString().slice(0, 10), to: today };
}

/** Today's date (YYYY-MM-DD) in the company time zone. */
export function activityToday(now: Date): string {
  // en-CA formats as YYYY-MM-DD
  return new Intl.DateTimeFormat('en-CA', { timeZone: ACTIVITY_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
