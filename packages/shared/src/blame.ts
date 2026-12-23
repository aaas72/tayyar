import { z } from 'zod';

/**
 * Blame (ADR-069): every line of a file with the commit that last changed it.
 * Consecutive lines from one commit form a range; commits are listed once.
 */

export const BLAME_LIMITS = {
  /** Larger files: 422 blame_too_large ("dosya blame için çok büyük"). */
  maxBytes: 1024 * 1024,
  maxLines: 5_000,
  /** `git blame` is stopped after this: 503 blame_timeout. */
  timeoutMs: 10_000,
} as const;

export const BlameCommitSchema = z.object({
  author: z.string(),
  /** Unix seconds (author time). */
  authorTime: z.number().int(),
  /** First line of the message. */
  summary: z.string(),
  /** The commit and path the lines came from before this commit; null for the first commit (boundary). */
  previous: z.object({ oid: z.string(), path: z.string() }).nullable(),
  boundary: z.boolean(),
});
export type BlameCommit = z.infer<typeof BlameCommitSchema>;

export const BlameRangeSchema = z.object({
  /** First line, 1-based. */
  start: z.number().int().min(1),
  count: z.number().int().min(1),
  commit: z.string(),
  /** The first line's number in that commit's version of the file. */
  originalStart: z.number().int().min(1),
});
export type BlameRange = z.infer<typeof BlameRangeSchema>;

export const BlameSchema = z.object({
  ref: z.string(),
  /** The commit the ref resolved to. */
  commit: z.string(),
  path: z.string(),
  lines: z.array(z.string()),
  commits: z.record(z.string(), BlameCommitSchema),
  ranges: z.array(BlameRangeSchema),
});
export type Blame = z.infer<typeof BlameSchema>;

/** Five shades for the age stripe: 0 = oldest commit of the file, 4 = newest. */
export function ageTone(time: number, oldest: number, newest: number): 0 | 1 | 2 | 3 | 4 {
  if (newest <= oldest) return 4;
  const at = Math.min(1, Math.max(0, (time - oldest) / (newest - oldest)));
  return Math.min(4, Math.floor(at * 5)) as 0 | 1 | 2 | 3 | 4;
}
