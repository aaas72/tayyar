import type { ProjectRole } from "@tayyar/shared";
import { currentMessages } from "@/i18n/dictionaries";

const ROLE_ORDER: ProjectRole[] = ["OWNER", "MAINTAINER", "DEVELOPER", "REPORTER"];

/** Project roles, highest first; the label is read in the current language. */
export const PROJECT_ROLES: readonly { readonly value: ProjectRole; readonly label: string }[] = ROLE_ORDER.map((value) => ({
  value,
  get label() {
    return currentMessages().ui.roles[value];
  },
}));

export const roleLabel = (role: ProjectRole | null) => (role && currentMessages().ui.roles[role]) || "—";

const RANK: Record<ProjectRole, number> = { REPORTER: 1, DEVELOPER: 2, MAINTAINER: 3, OWNER: 4 };

/**
 * Roles the UI offers to an actor (ADR-038 §3). Only a convenience: the
 * API decides, and an ADMIN override may set any role.
 */
export function grantableRoles(actor: ProjectRole | null, override: boolean): ProjectRole[] {
  if (override || actor === "OWNER") return PROJECT_ROLES.map((r) => r.value);
  if (actor !== "MAINTAINER") return [];
  return PROJECT_ROLES.map((r) => r.value).filter((r) => RANK[r] < RANK.MAINTAINER);
}

export function canTouch(actor: ProjectRole | null, override: boolean, target: ProjectRole): boolean {
  if (override || actor === "OWNER") return true;
  return actor === "MAINTAINER" && RANK[target] < RANK.MAINTAINER;
}

/** System roles that may create projects (ADR-035); UX only, the API enforces. */
export const CREATOR_ROLES = ["ADMIN", "PROJECT_MANAGER"] as const;

export const canCreateProjects = (systemRole: string) => (CREATOR_ROLES as readonly string[]).includes(systemRole);
