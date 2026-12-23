import { z } from 'zod';
import { RefSchema } from './git.js';

/**
 * Repository home sidebar (ADR-079): the languages of a commit's files and
 * the people who made its commits. Read-only, `repository.read`.
 */
export const RepoInsightQuerySchema = z.strictObject({
  /** Defaults to the default branch. */
  ref: RefSchema.optional(),
});

export const LanguageStatSchema = z.object({
  name: z.string(),
  /** #rrggbb, drawn as an SVG fill */
  color: z.string().regex(/^#[0-9a-f]{6}$/),
  bytes: z.number().int().nonnegative(),
  /** one decimal, the list sums to ~100 */
  percent: z.number(),
});
export type LanguageStat = z.infer<typeof LanguageStatSchema>;

export const RepoLanguagesSchema = z.object({
  /** null: the repository is empty or the ref has no commit */
  commit: z.string().nullable(),
  /** largest first; small ones are folded into "Diğer" */
  languages: z.array(LanguageStatSchema),
});
export type RepoLanguages = z.infer<typeof RepoLanguagesSchema>;

export const ContributorSchema = z.object({
  /** the name in the commits (the most recent one used) */
  name: z.string(),
  /** the platform account with that commit e-mail, if any (not deleted) */
  user: z.object({ username: z.string(), displayName: z.string() }).nullable(),
  commits: z.number().int().positive(),
});
export type Contributor = z.infer<typeof ContributorSchema>;

export const RepoContributorsSchema = z.object({
  commit: z.string().nullable(),
  /** distinct authors among the scanned commits */
  total: z.number().int().nonnegative(),
  /** most commits first, at most CONTRIBUTORS_SHOWN */
  contributors: z.array(ContributorSchema),
  /** history longer than CONTRIBUTORS_SCAN_LIMIT commits: counts cover the newest ones */
  truncated: z.boolean(),
});
export type RepoContributors = z.infer<typeof RepoContributorsSchema>;

export const CONTRIBUTORS_SHOWN = 30;
export const CONTRIBUTORS_SCAN_LIMIT = 20_000;
