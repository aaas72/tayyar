import { z } from 'zod';
import { isValidRefName } from './git.js';

/**
 * Branch protection (ADR-043 §1-5). The API decides; the web uses the same
 * matcher to show which branches a pattern covers.
 */

export const PROTECTION_RULE_LIMIT = 50;
export const REQUIRED_APPROVALS_MAX = 10;

/** Roles a rule can ask for, lowest first. */
export const PROTECTION_ROLES = ['DEVELOPER', 'MAINTAINER', 'OWNER'] as const;
export const ProtectionRoleSchema = z.enum(PROTECTION_ROLES);
export type ProtectionRole = z.infer<typeof ProtectionRoleSchema>;

/**
 * A branch name in which `*` (no `/`) and `**` (any, `/` included) are
 * wildcards. Without its wildcards it must be a valid branch name.
 */
export function isValidBranchPattern(pattern: string): boolean {
  if (pattern.length === 0 || pattern.length > 255 || pattern.includes('***')) return false;
  return isValidRefName(pattern.replace(/\*/g, 'x'));
}

const patternCache = new Map<string, RegExp>();

/** Whether `branch` (no refs/heads/) matches `pattern` (ADR-043 §2). */
export function matchesBranchPattern(pattern: string, branch: string): boolean {
  let re = patternCache.get(pattern);
  if (!re) {
    let source = '';
    for (let i = 0; i < pattern.length; i++) {
      const c = pattern[i]!;
      if (c === '*' && pattern[i + 1] === '*') {
        source += '.*';
        i++;
      } else if (c === '*') {
        source += '[^/]*';
      } else {
        source += c.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
      }
    }
    re = new RegExp(`^${source}$`, 's');
    if (patternCache.size > 1000) patternCache.clear();
    patternCache.set(pattern, re);
  }
  return re.test(branch);
}

export const BranchPatternSchema = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine(isValidBranchPattern, 'branch_pattern_invalid');

export const REQUIRED_STATUS_CHECKS_MAX = 20;
/** A commit status context (ADR-060 §9-10): `ci`, `ci/build`. */
export const StatusContextSchema = z.string().trim().regex(/^[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)*$/, 'status_check_invalid').max(100);
const StatusChecksSchema = z
  .array(StatusContextSchema)
  .max(REQUIRED_STATUS_CHECKS_MAX, 'status_checks_too_many')
  .transform((checks) => [...new Set(checks)].sort());

const ruleFields = {
  requirePullRequest: z.boolean(),
  requiredApprovals: z.number().int().min(0).max(REQUIRED_APPROVALS_MAX),
  dismissStaleApprovals: z.boolean(),
  blockOnChangesRequested: z.boolean(),
  allowForcePush: z.boolean(),
  allowDeletion: z.boolean(),
  pushMinRole: ProtectionRoleSchema,
  mergeMinRole: ProtectionRoleSchema,
  /** contexts that must be `success` on the head commit before a web merge (ADR-060 §10) */
  requiredStatusChecks: StatusChecksSchema,
  /** each changed file needs an approval by one of its code owners (ADR-073 §6) */
  requireCodeOwnerReview: z.boolean(),
};

/** Defaults of ADR-043 §1 (also the database defaults). */
export const PROTECTION_DEFAULTS = {
  requirePullRequest: true,
  requiredApprovals: 1,
  dismissStaleApprovals: true,
  blockOnChangesRequested: true,
  allowForcePush: false,
  allowDeletion: false,
  pushMinRole: 'MAINTAINER',
  mergeMinRole: 'DEVELOPER',
  requiredStatusChecks: [] as string[],
  requireCodeOwnerReview: false,
} as const satisfies { [K in keyof typeof ruleFields]: z.infer<(typeof ruleFields)[K]> };

/** Omitted fields take PROTECTION_DEFAULTS. */
export const CreateBranchProtectionSchema = z.strictObject({
  pattern: BranchPatternSchema,
  requirePullRequest: ruleFields.requirePullRequest.optional(),
  requiredApprovals: ruleFields.requiredApprovals.optional(),
  dismissStaleApprovals: ruleFields.dismissStaleApprovals.optional(),
  blockOnChangesRequested: ruleFields.blockOnChangesRequested.optional(),
  allowForcePush: ruleFields.allowForcePush.optional(),
  allowDeletion: ruleFields.allowDeletion.optional(),
  pushMinRole: ruleFields.pushMinRole.optional(),
  mergeMinRole: ruleFields.mergeMinRole.optional(),
  requiredStatusChecks: ruleFields.requiredStatusChecks.optional(),
  requireCodeOwnerReview: ruleFields.requireCodeOwnerReview.optional(),
});
export type CreateBranchProtection = z.infer<typeof CreateBranchProtectionSchema>;

export const UpdateBranchProtectionSchema = CreateBranchProtectionSchema.partial().refine((v) => Object.keys(v).length > 0, 'no_change');
export type UpdateBranchProtection = z.infer<typeof UpdateBranchProtectionSchema>;

export const ProtectionRuleFieldsSchema = z.object(ruleFields);
export type ProtectionRuleFields = z.infer<typeof ProtectionRuleFieldsSchema>;

export const BranchProtectionSchema = ProtectionRuleFieldsSchema.extend({
  id: z.string(),
  pattern: z.string(),
  /** Existing branches the pattern matches (of the first BRANCH_LIST_LIMIT). */
  matchingBranches: z.number().int(),
  createdBy: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type BranchProtection = z.infer<typeof BranchProtectionSchema>;

export const BranchProtectionListSchema = z.object({ rules: z.array(BranchProtectionSchema) });
export type BranchProtectionList = z.infer<typeof BranchProtectionListSchema>;

/** The rules covering one branch, combined; `patterns` lists them. */
export interface EffectiveProtection extends ProtectionRuleFields {
  patterns: string[];
}

const roleRank = (role: ProtectionRole): number => PROTECTION_ROLES.indexOf(role);
const higher = (a: ProtectionRole, b: ProtectionRole): ProtectionRole => (roleRank(a) >= roleRank(b) ? a : b);

/**
 * Every rule matching `branch`, combined so that each field takes its
 * strictest value (ADR-043 §3): adding a rule never loosens protection.
 * null = the branch is not protected.
 */
export function effectiveProtection(rules: ReadonlyArray<ProtectionRuleFields & { pattern: string }>, branch: string): EffectiveProtection | null {
  const matching = rules.filter((r) => matchesBranchPattern(r.pattern, branch));
  if (matching.length === 0) return null;
  return matching.reduce<EffectiveProtection>(
    (acc, r) => ({
      patterns: [...acc.patterns, r.pattern],
      requirePullRequest: acc.requirePullRequest || r.requirePullRequest,
      requiredApprovals: Math.max(acc.requiredApprovals, r.requiredApprovals),
      dismissStaleApprovals: acc.dismissStaleApprovals || r.dismissStaleApprovals,
      blockOnChangesRequested: acc.blockOnChangesRequested || r.blockOnChangesRequested,
      allowForcePush: acc.allowForcePush && r.allowForcePush,
      allowDeletion: acc.allowDeletion && r.allowDeletion,
      pushMinRole: higher(acc.pushMinRole, r.pushMinRole),
      mergeMinRole: higher(acc.mergeMinRole, r.mergeMinRole),
      requiredStatusChecks: [...new Set([...acc.requiredStatusChecks, ...r.requiredStatusChecks])].sort(),
      requireCodeOwnerReview: acc.requireCodeOwnerReview || r.requireCodeOwnerReview,
    }),
    {
      patterns: [],
      requirePullRequest: false,
      requiredApprovals: 0,
      dismissStaleApprovals: false,
      blockOnChangesRequested: false,
      allowForcePush: true,
      allowDeletion: true,
      pushMinRole: 'DEVELOPER',
      mergeMinRole: 'DEVELOPER',
      requiredStatusChecks: [],
      requireCodeOwnerReview: false,
    },
  );
}

/** What a ref update does to a branch (ADR-043 §4). */
export type BranchChange = 'create' | 'update' | 'force' | 'delete';

/**
 * Why a change to a protected branch is refused, or null when allowed.
 * `role` is the user's effective repository role (null = none).
 */
export type ProtectionRefusal = 'deletion' | 'force_push' | 'pull_request_required' | 'push_role' | 'creation';

export function protectionRefusal(
  protection: EffectiveProtection | null,
  change: BranchChange,
  role: 'REPORTER' | 'DEVELOPER' | 'MAINTAINER' | 'OWNER' | null,
): ProtectionRefusal | null {
  if (!protection) return null;
  if (change === 'delete' && !protection.allowDeletion) return 'deletion';
  if (change === 'force' && !protection.allowForcePush) return 'force_push';
  // A force push is a direct push too: it cannot replace the pull request.
  if ((change === 'update' || change === 'force') && protection.requirePullRequest) return 'pull_request_required';
  if (!role || role === 'REPORTER' || roleRank(role) < roleRank(protection.pushMinRole)) return 'push_role';
  // Creating such a branch is a direct push too: a Developer who may delete it (allowDeletion)
  // must not bring it back with any content. Maintainers may, as they may edit the rule
  // anyway, so `release/*` style rules keep working (security review 2026-12, G4).
  if (change === 'create' && protection.requirePullRequest && roleRank(role) < roleRank('MAINTAINER')) return 'creation';
  return null;
}

/** Whether `role` may merge into a branch with this protection. */
export function meetsMergeRole(protection: EffectiveProtection | null, role: 'REPORTER' | 'DEVELOPER' | 'MAINTAINER' | 'OWNER' | null): boolean {
  if (!protection) return true;
  return !!role && role !== 'REPORTER' && roleRank(role) >= roleRank(protection.mergeMinRole);
}
