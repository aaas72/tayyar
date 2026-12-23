"use client";

import type { Repository } from "@tayyar/shared";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { CodeIcon, GearIcon, IssueOpenedIcon, PlayIcon, PullRequestIcon, ShieldIcon, TagIcon } from "@/components/icons";
import { Counter, type NavItem } from "@/components/ui";
import { currentMessages, type Messages } from "@/i18n";
import { ciHref } from "@/lib/ci";
import { issuesHref } from "@/lib/issue";
import { pullsHref } from "@/lib/pull";
import { releasesHref } from "@/lib/release";
import { repoHref } from "@/lib/repo";

const MANAGE = ["repository.settings", "repository.archive", "repository.transfer", "repository.delete", "member.manage"] as const;

/** Whether the caller may open the settings page (directly or as an ADMIN override). */
export const canManage = (repo: Repository) =>
  MANAGE.some((p) => repo.access.permissions.includes(p) || repo.access.overridePermissions.includes(p));

export type RepoTab = "code" | "issues" | "pulls" | "ci" | "commits" | "branches" | "releases" | "security" | "compare" | "settings";

/**
 * Pages without an entry of their own in the menu (ADR-062): commits, branches and compare are
 * reached from the code page and from pull requests; the menu marks "Kod" for them.
 */
export const menuKey = (tab: RepoTab): RepoTab => (tab === "commits" || tab === "branches" || tab === "compare" ? "code" : tab);

/** The sections of a repository (ADR-045 §2, ADR-062): the left menu and, on narrow screens, the tabs. */
export function repoSections(repo: Repository, m: Messages = currentMessages()): NavItem[] {
  const t = m.repoSections;
  const items: NavItem[] = [
    { key: "code", href: repoHref(repo.fullName), label: t.code, icon: <CodeIcon /> },
    {
      key: "issues",
      href: issuesHref(repo.fullName),
      label: t.issues,
      icon: <IssueOpenedIcon />,
      ...(repo.openIssues
        ? {
            counter: (
              <>
                <span aria-hidden>
                  <Counter>{repo.openIssues}</Counter>
                </span>
                <span className="sr-only">, {t.openIssues(repo.openIssues)}</span>
              </>
            ),
          }
        : {}),
    },
    { key: "pulls", href: pullsHref(repo.fullName), label: t.pulls, icon: <PullRequestIcon /> },
    { key: "ci", href: ciHref(repo.fullName), label: t.ci, icon: <PlayIcon /> },
    { key: "releases", href: releasesHref(repo.fullName), label: t.releases, icon: <TagIcon /> },
    {
      key: "security",
      href: `${repoHref(repo.fullName)}/security`,
      label: t.security,
      icon: <ShieldIcon />,
      // ADR-074 §9: the number of open dependency alerts, only when there are some
      ...(repo.openSecurityAlerts
        ? {
            counter: (
              <>
                <span aria-hidden>
                  <Counter>{repo.openSecurityAlerts}</Counter>
                </span>
                <span className="sr-only">, {t.openAlerts(repo.openSecurityAlerts)}</span>
              </>
            ),
          }
        : {}),
    },
  ];
  if (canManage(repo)) items.push({ key: "settings", href: `${repoHref(repo.fullName)}/settings`, label: t.settings, icon: <GearIcon /> });
  return items;
}

export type CurrentRepo = { repo: Repository; active: RepoTab };

/** Parts of a long page (repository settings) listed under its entry in the left menu (ADR-055 §2). */
export type PageSection = { id: string; label: string; danger?: boolean };
export type PageSections = { items: PageSection[]; active: string | null };
const PageSectionsContext = createContext<PageSections | null>(null);
const SetPageSectionsContext = createContext<(value: PageSections | null) => void>(() => undefined);

const CurrentRepoContext = createContext<CurrentRepo | null>(null);
const SetCurrentRepoContext = createContext<(value: CurrentRepo) => void>(() => undefined);

/** Holds the repository the open page shows, so the app menu can list its sections. */
export function RepoNavProvider({ children }: { children: ReactNode }) {
  const [current, setCurrent] = useState<CurrentRepo | null>(null);
  const [sections, setSections] = useState<PageSections | null>(null);
  return (
    <SetCurrentRepoContext value={setCurrent}>
      <CurrentRepoContext value={current}>
        <SetPageSectionsContext value={setSections}>
          <PageSectionsContext value={sections}>{children}</PageSectionsContext>
        </SetPageSectionsContext>
      </CurrentRepoContext>
    </SetCurrentRepoContext>
  );
}

/**
 * Called by every repository page (through RepoHeader). Nothing is cleared on
 * unmount: the menu shows the repository only while the URL is inside it, so
 * moving between two pages of the same repository does not flicker.
 */
export function usePublishRepo(repo: Repository, active: RepoTab) {
  const set = useContext(SetCurrentRepoContext);
  useEffect(() => {
    set({ repo, active });
  }, [set, repo, active]);
}

/** The repository of the open page, or null outside a repository. */
export function useCurrentRepo(pathname: string): CurrentRepo | null {
  const current = useContext(CurrentRepoContext);
  if (!current) return null;
  const base = repoHref(current.repo.fullName);
  return pathname === base || pathname.startsWith(`${base}/`) ? current : null;
}

/**
 * Publishes the sections of the open page and marks the one being read
 * (scroll position). Cleared when the page goes away.
 */
export function usePublishPageSections(items: PageSection[]) {
  const set = useContext(SetPageSectionsContext);
  const [active, setActive] = useState<string | null>(null);
  // The list is rebuilt on every render of the page; observe again only when the sections change.
  const ids = items.map((s) => s.id).join(",");
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return; // no highlight, links still work
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
        if (visible) setActive(visible.target.id);
      },
      { rootMargin: "0px 0px -70% 0px" },
    );
    for (const id of ids.split(",")) {
      const el = id ? document.getElementById(id) : null;
      if (el) observer.observe(el);
    }
    return () => observer.disconnect();
  }, [ids]);
  const key = JSON.stringify(items);
  useEffect(() => {
    const list = JSON.parse(key) as PageSection[];
    set({ items: list, active: active ?? list[0]?.id ?? null });
  }, [set, key, active]);
  useEffect(() => () => set(null), [set]);
}

export function usePageSections(): PageSections | null {
  return useContext(PageSectionsContext);
}
