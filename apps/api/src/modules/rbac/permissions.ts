/**
 * Roles and permissions live in code (ADR-016); the database only stores
 * memberships. Source: SECURITY_ARCHITECTURE §4.2. Changing this file needs
 * an ADR and updates the matrix test (permissions.spec.ts).
 */

export const ROLES = ['REPORTER', 'DEVELOPER', 'MAINTAINER', 'OWNER'] as const;
export type Role = (typeof ROLES)[number];

const RANK: Record<Role, number> = { REPORTER: 1, DEVELOPER: 2, MAINTAINER: 3, OWNER: 4 };

export function roleRank(role: Role | null | undefined): number {
  return role ? RANK[role] : 0;
}

/** Highest of the given roles; null when none. */
export function maxRole(...roles: (Role | null | undefined)[]): Role | null {
  let best: Role | null = null;
  for (const role of roles) if (roleRank(role) > roleRank(best)) best = role!;
  return best;
}

/**
 * Lowest role that holds each permission. Entries marked * in §4.2
 * (pull_request.merge, branch.protected.push) additionally depend on the
 * protected-branch rule (Phase 5/7); this is the base the rule narrows.
 */
export const MIN_ROLE = {
  'project.read': 'REPORTER',
  'repository.read': 'REPORTER',
  'comment.create': 'REPORTER',
  /** ADR-058 §3: open issues; edit and close one's own */
  'issue.create': 'REPORTER',
  'repository.push': 'DEVELOPER',
  'pull_request.create': 'DEVELOPER',
  /** ADR-058 §3: labels, assignees, closing and editing others' issues */
  'issue.triage': 'DEVELOPER',
  /** ADR-060 §11: re-run and cancel CI runs (seeing them is repository.read) */
  'ci.run': 'DEVELOPER',
  'review.approve': 'DEVELOPER',
  'pull_request.merge': 'DEVELOPER',
  'branch.protected.push': 'MAINTAINER',
  'release.manage': 'MAINTAINER',
  'tag.create': 'MAINTAINER',
  'repository.settings': 'MAINTAINER',
  'branch_protection.manage': 'MAINTAINER',
  /** ADR-074 §7: dismiss and reopen dependency alerts (seeing them is repository.read) */
  'security_alert.manage': 'MAINTAINER',
  'repository.create': 'MAINTAINER',
  'member.manage': 'MAINTAINER',
  'repository.delete': 'OWNER',
  'repository.transfer': 'OWNER',
  'repository.archive': 'OWNER',
  'project.delete': 'OWNER',
  'project.settings': 'OWNER',
} as const satisfies Record<string, Role>;

export type Permission = keyof typeof MIN_ROLE;
export const PERMISSIONS = Object.keys(MIN_ROLE) as Permission[];

export function roleHas(role: Role | null, permission: Permission): boolean {
  return roleRank(role) >= roleRank(MIN_ROLE[permission]);
}

/** Changes content; refused on an archived repository (read-only). */
export const WRITE_PERMISSIONS: ReadonlySet<Permission> = new Set<Permission>([
  'comment.create',
  'issue.create',
  'issue.triage',
  'ci.run',
  'repository.push',
  'pull_request.create',
  'review.approve',
  'pull_request.merge',
  'branch.protected.push',
  'release.manage',
  'tag.create',
  'branch_protection.manage',
  'security_alert.manage',
]);

/** ADMIN and AUDITOR read everything (ADR-026). */
export const SYSTEM_READ_PERMISSIONS: ReadonlySet<Permission> = new Set<Permission>(['project.read', 'repository.read']);

/**
 * Management actions an ADMIN may take on a resource they are not a member
 * of, with a mandatory reason, audited as admin.override (ADR-026, ADR-038;
 * repository.archive: ADR-039 §4).
 * Push, merge and settings are not among them.
 */
export const ADMIN_OVERRIDE_PERMISSIONS: ReadonlySet<Permission> = new Set<Permission>([
  'member.manage',
  'repository.transfer',
  'repository.delete',
  'repository.archive',
  'project.delete',
]);
