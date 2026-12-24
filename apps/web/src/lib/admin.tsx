import type { SessionInfo } from "@tayyar/shared";
import type { ReactNode } from "react";
import { ClockIcon, HistoryIcon, HomeIcon, PersonIcon, PlayIcon, ProjectIcon, TrashIcon } from "@/components/icons";
import type { Messages } from "@/i18n";

type Role = SessionInfo["user"]["systemRole"];

export interface AdminSection {
  /** the path segment after /admin ("" = the overview) */
  key: string;
  /** label in the dictionary (ADR-084) */
  id: keyof Messages["adminSections"];
  href: string;
  icon: ReactNode;
  /** roles that may open it; the API enforces the same */
  roles: readonly Role[];
}

/**
 * Administration sections and who sees them. AUDITOR (company owner) reads
 * the overview, projects, maintenance runs and the audit trail but manages
 * nothing (ADR-026, ADR-049 §7, Phase 9 plan §3). The first one is where
 * "Administration" leads.
 */
export const ADMIN_SECTIONS: readonly AdminSection[] = [
  { key: "", id: "overview", href: "/admin", icon: <HomeIcon />, roles: ["ADMIN", "AUDITOR"] },
  { key: "users", id: "users", href: "/admin/users", icon: <PersonIcon />, roles: ["ADMIN"] },
  { key: "projects", id: "projects", href: "/admin/projects", icon: <ProjectIcon />, roles: ["ADMIN", "AUDITOR"] },
  { key: "maintenance", id: "maintenance", href: "/admin/maintenance", icon: <ClockIcon />, roles: ["ADMIN", "AUDITOR"] },
  { key: "ci", id: "ci", href: "/admin/ci", icon: <PlayIcon />, roles: ["ADMIN", "AUDITOR"] },
  { key: "repos", id: "repos", href: "/admin/repos", icon: <TrashIcon />, roles: ["ADMIN"] },
  { key: "audit", id: "audit", href: "/admin/audit", icon: <HistoryIcon />, roles: ["ADMIN", "AUDITOR"] },
];

export const adminSectionsFor = (role: Role) => ADMIN_SECTIONS.filter((s) => s.roles.includes(role));

/** Where "Administration" leads for this role; null if the role has no administration. */
export const adminHome = (role: Role): string | null => adminSectionsFor(role)[0]?.href ?? null;
