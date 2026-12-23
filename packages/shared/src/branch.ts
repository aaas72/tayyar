import { z } from 'zod';
import { BranchNameSchema, OBJECT_ID_PATTERN, RefSchema } from './git.js';
import { CommitSummarySchema } from './repo.js';

/** Branches (Phase 5, PHASE_5 plan §API). Names are validated as in GIT_ENGINE §5. */

/** Branches returned at most; larger repositories are cut (truncated: true). */
export const BRANCH_LIST_LIMIT = 1_000;

export const BranchSchema = z.object({
  name: z.string(),
  commit: CommitSummarySchema,
  isDefault: z.boolean(),
  /** A branch protection rule matches (ADR-043). */
  protected: z.boolean(),
});
export type Branch = z.infer<typeof BranchSchema>;

export const BranchListSchema = z.object({
  defaultBranch: z.string(),
  /** Default branch first, then by latest commit. */
  branches: z.array(BranchSchema),
  truncated: z.boolean(),
});
export type BranchList = z.infer<typeof BranchListSchema>;

export const CreateBranchRequestSchema = z.strictObject({
  name: BranchNameSchema,
  /** Branch, tag or full commit id to start from. */
  from: RefSchema,
});
export type CreateBranchRequest = z.input<typeof CreateBranchRequestSchema>;

/** DELETE …/branches/<name>?expectedOid=: refuses with 409 ref_changed if the branch moved. */
export const DeleteBranchQuerySchema = z.strictObject({
  expectedOid: z.string().regex(OBJECT_ID_PATTERN).optional(),
});
