import {
  ADMIN_OVERRIDE_PERMISSIONS,
  PERMISSIONS,
  SYSTEM_READ_PERMISSIONS,
  WRITE_PERMISSIONS,
  maxRole,
  roleHas,
  type Permission,
  type Role,
} from './permissions.js';

export type SystemRole = 'ADMIN' | 'AUDITOR' | 'PROJECT_MANAGER' | 'USER';

export interface Actor {
  userId: string;
  systemRole: SystemRole;
}

/**
 * What the policy needs to know about a resource. Built by the resolvers of
 * the owning modules (SYSTEM_ARCHITECTURE §5.3/5); Rbac never reads the
 * projects or repositories tables itself.
 */
export type ResourceContext =
  | { kind: 'project'; projectId: string }
  /** a namespace as a place to create repositories in (Phase 4, repository.create) */
  | {
      kind: 'namespace';
      namespaceKind: 'USER' | 'PROJECT';
      ownerUserId: string | null;
      projectId: string | null;
    }
  | {
      kind: 'repository';
      repositoryId: string;
      namespaceKind: 'USER' | 'PROJECT';
      /** personal repository owner (namespaces.user_id) */
      ownerUserId: string | null;
      /** project repository (namespaces.project_id) */
      projectId: string | null;
      isArchived: boolean;
    };

/** The actor's own memberships for the resource (loaded by MembershipService). */
export interface Memberships {
  projectRole: Role | null;
  collaboratorRole: Role | null;
}

export interface Access {
  /** effective role from ownership and memberships (SECURITY §4.1); null = none */
  role: Role | null;
  /** may know the resource exists; false → answer 404 */
  visible: boolean;
  /** visible only through ADMIN/AUDITOR (not a member) → audit admin access */
  viaSystemRole: boolean;
  permissions: ReadonlySet<Permission>;
  /** usable only with a reason, audited as admin.override */
  overridePermissions: ReadonlySet<Permission>;
}

export type Decision = 'allow' | 'needs_reason' | 'forbidden' | 'hidden';

/** Effective role: max(personal ownership → OWNER, project role, collaborator role). */
export function effectiveRole(actor: Actor, ctx: ResourceContext, m: Memberships): Role | null {
  if (ctx.kind === 'project') return m.projectRole;
  if (ctx.kind === 'namespace') {
    return ctx.namespaceKind === 'USER' ? (ctx.ownerUserId === actor.userId ? 'OWNER' : null) : m.projectRole;
  }
  const owner: Role | null = ctx.namespaceKind === 'USER' && ctx.ownerUserId === actor.userId ? 'OWNER' : null;
  const project = ctx.namespaceKind === 'PROJECT' ? m.projectRole : null;
  return maxRole(owner, project, m.collaboratorRole);
}

/** The single authorization decision (SECURITY §4.3). Pure: no I/O. */
export function resolveAccess(actor: Actor, ctx: ResourceContext, m: Memberships): Access {
  const role = effectiveRole(actor, ctx, m);
  const archived = ctx.kind === 'repository' && ctx.isArchived;
  const permissions = new Set<Permission>();
  for (const p of PERMISSIONS) {
    if (roleHas(role, p) && !(archived && WRITE_PERMISSIONS.has(p))) permissions.add(p);
  }

  const system = actor.systemRole === 'ADMIN' || actor.systemRole === 'AUDITOR';
  let viaSystemRole = false;
  if (system) {
    for (const p of SYSTEM_READ_PERMISSIONS) {
      if (!permissions.has(p)) {
        permissions.add(p);
        viaSystemRole = true;
      }
    }
  }

  const overridePermissions = new Set<Permission>();
  if (actor.systemRole === 'ADMIN') {
    for (const p of ADMIN_OVERRIDE_PERMISSIONS) if (!permissions.has(p)) overridePermissions.add(p);
  }

  return { role, visible: permissions.size > 0, viaSystemRole, permissions, overridePermissions };
}

export function decide(access: Access, permission: Permission): Decision {
  if (!access.visible) return 'hidden';
  if (access.permissions.has(permission)) return 'allow';
  if (access.overridePermissions.has(permission)) return 'needs_reason';
  return 'forbidden';
}
