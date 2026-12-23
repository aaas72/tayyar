import { roleRank, type Role } from './permissions.js';

export interface MemberChange {
  /** the actor's effective role on the resource (null for an ADMIN override) */
  actorRole: Role | null;
  /** ADMIN acting with a reason on a resource they do not belong to */
  override: boolean;
  /** the target's current membership role; null when adding */
  current: Role | null;
  /** the new role; null when removing */
  next: Role | null;
  /** the actor changes their own membership */
  self: boolean;
}

export type MemberChangeResult = 'ok' | 'role_not_allowed' | 'self_change_not_allowed';

/**
 * ADR-038 §3: an OWNER may grant, change and remove any role (OWNER
 * included); a MAINTAINER only roles below their own, and never touches a
 * member at or above their own level. Anyone may leave. Nobody adds
 * themselves, and an ADMIN override never changes the ADMIN's own role
 * (no self-escalation, B4). The "at least one active OWNER" rule needs the
 * database and is checked by MembershipService.
 */
export function checkMemberChange(change: MemberChange): MemberChangeResult {
  if (change.self) {
    if (change.next === null) return 'ok';
    if (change.current === null || change.override) return 'self_change_not_allowed';
  }
  if (change.override) return 'ok';
  const actor = roleRank(change.actorRole);
  if (actor === roleRank('OWNER')) return 'ok';
  if (actor < roleRank('MAINTAINER')) return 'role_not_allowed';
  if (roleRank(change.current) >= actor) return 'role_not_allowed';
  if (change.next !== null && roleRank(change.next) >= actor) return 'role_not_allowed';
  return 'ok';
}
