"use client";

import { REPO_PATHS, type NotificationList, type RepositoryList, type UserIssueList } from "@tayyar/shared";
import Link from "next/link";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { BellIcon, IssueOpenedIcon, LogoIcon, ProjectIcon, RepoIcon, SearchIcon, ShieldIcon } from "@/components/icons";
import { IssueLabel } from "@/components/issue-label";
import { Alert, Avatar, LinkButton, RelativeTime, TextLink, inputClass } from "@/components/ui";
import { adminHome } from "@/lib/admin";
import { api } from "@/lib/api";
import { issueHref } from "@/lib/issue";
import { NOTIFICATION_ICONS, notificationHref } from "@/lib/notification";
import { NOTIFICATION_TEXT } from "@/lib/pull";
import { repoHref } from "@/lib/repo";
import { useSession } from "@/lib/session";
import { useMessages } from "@/i18n";
import { fill } from "@/i18n/fill";
import { HealthStatus } from "./health-status";

/**
 * Dashboard (ADR-045 §1, ADR-062): what waits for the caller (unread notifications, assigned
 * issues) and the repositories they worked on last; all their repositories on the right.
 */
export function Home() {
  const m = useMessages().pages.home;
  const { state } = useSession();
  const signedIn = state.status === "authenticated" && state.info.session.state === "ACTIVE";
  const [repos, setRepos] = useState<RepositoryList | null>(null);
  useEffect(() => {
    if (signedIn) api<RepositoryList>(`${REPO_PATHS.repos}?page=1`).then(setRepos, () => setRepos(null));
  }, [signedIn]);
  if (state.status === "loading") return null;
  if (state.status === "anonymous") {
    return (
      <main className="mx-auto flex w-full max-w-xl flex-1 flex-col items-center justify-center gap-6 px-6 py-24 text-center">
        <LogoIcon size={56} className="text-brand" />
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">Tayyar</h1>
          <p className="mt-2 text-muted">{m.tagline}</p>
        </div>
        <p>
          {fill(m.signInPrompt, {
            link: (
              <Link href="/login" className="font-semibold text-accent hover:underline">
                {m.signInLink}
              </Link>
            ),
          })}
        </p>
        <div className="w-full">
          <HealthStatus />
        </div>
      </main>
    );
  }
  const { user, session } = state.info;
  if (session.state === "MFA_PENDING" || session.state === "MFA_ENROLLMENT") {
    return (
      <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center gap-4 px-6 py-24">
        <Alert kind="info">
          {session.state === "MFA_PENDING" ? (
            <TextLink href="/login/mfa">{m.finishMfa}</TextLink>
          ) : (
            <TextLink href="/mfa-setup">{m.setUpMfa}</TextLink>
          )}
        </Alert>
      </main>
    );
  }
  return (
    <main className="mx-auto grid w-full max-w-[1600px] flex-1 content-start gap-8 px-4 py-6 sm:px-6 lg:grid-cols-[minmax(0,1fr)_300px] lg:px-8 lg:py-8">
      <div className="flex min-w-0 flex-col gap-6">
        <div className="flex items-center gap-4">
          <Avatar name={user.username} size={64} />
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">{m.welcome(user.displayName)}</h1>
            <p className="text-sm text-muted">
              {fill(m.signedInAs, { user: user.username, link: <TextLink href={`/${user.username}`}>{m.profileLink}</TextLink> })}
            </p>
          </div>
        </div>
        {user.mfaAvailable && !user.mfaEnabled && <MfaHint />}
        <Waiting />
        {repos && repos.items.length === 0 ? (
          <section className="flex flex-col gap-3">
            <h2 className="text-base font-semibold">{m.gettingStarted}</h2>
            <div className="grid gap-3 sm:grid-cols-2">
              <Shortcut href="/repos/new" icon={<RepoIcon size={20} />} title={m.newRepoTitle} text={m.newRepoText} />
              <Shortcut href="/projects" icon={<ProjectIcon size={20} />} title={m.projectsTitle} text={m.projectsText} />
            </div>
          </section>
        ) : (
          <RecentWork repos={repos?.items ?? null} />
        )}
        {adminHome(user.systemRole) !== null && (
          <section className="flex flex-col gap-3">
            <h2 className="text-base font-semibold">{m.systemStatus}</h2>
            <HealthStatus detail />
          </section>
        )}
      </div>
      <aside className="self-start rounded-md border border-line bg-canvas p-4">
        <RecentRepos list={repos} />
      </aside>
    </main>
  );
}

const MFA_HINT_KEY = "tayyar_mfa_hint_hidden";

/**
 * A suggestion, not a warning (ADR-055 §4): the roles that must use MFA are
 * sent to set it up at sign-in; for the others it can be hidden on this
 * device (a UI preference, nothing secret).
 */
const onStorage = (change: () => void) => {
  window.addEventListener("storage", change);
  return () => window.removeEventListener("storage", change);
};

function MfaHint() {
  const m = useMessages().pages.home;
  // Server render and hydration: hidden; then the stored choice.
  const stored = useSyncExternalStore(onStorage, () => window.localStorage.getItem(MFA_HINT_KEY) === "1", () => true);
  const [dismissed, setDismissed] = useState(false);
  if (stored || dismissed) return null;
  return (
    <div className="flex items-center gap-3 rounded-md border border-line bg-canvas px-4 py-2.5 text-sm">
      <ShieldIcon className="text-muted" />
      <span className="flex-1">
        {fill(m.mfaHint, { link: <TextLink href="/mfa-setup">{m.mfaHintLink}</TextLink> })}
      </span>
      <button
        type="button"
        className="rounded-md px-2 py-1 text-xs text-muted hover:bg-inset hover:text-fg"
        onClick={() => {
          window.localStorage.setItem(MFA_HINT_KEY, "1");
          setDismissed(true);
        }}
      >
        {m.hide}
      </button>
    </div>
  );
}

function Shortcut({ href, icon, title, text }: { href: string; icon: ReactNode; title: string; text: string }) {
  return (
    <Link href={href} className="group flex flex-col gap-2 rounded-md border border-line bg-canvas p-4 transition-colors hover:border-brand">
      <span className="flex size-9 items-center justify-center rounded-md bg-brand-subtle text-fg">{icon}</span>
      <span className="font-semibold group-hover:text-accent">{title}</span>
      <span className="text-sm text-muted">{text}</span>
    </Link>
  );
}

/**
 * What waits for the caller (ADR-062): unread notifications (review requests, comments, failed
 * CI runs…) and open issues assigned to them (ADR-058 §11). One line when there is nothing.
 */
function Waiting() {
  const m = useMessages().pages.home;
  const [notes, setNotes] = useState<NotificationList | null>(null);
  const [issues, setIssues] = useState<UserIssueList | null>(null);
  useEffect(() => {
    api<NotificationList>("/api/v1/notifications?filter=unread&page=1").then(setNotes, () => setNotes(null));
    api<UserIssueList>("/api/v1/user/issues?filter=assigned&state=open").then(setIssues, () => setIssues(null));
  }, []);
  if (!notes && !issues) return null;
  const nothing = (notes?.total ?? 0) === 0 && (issues?.total ?? 0) === 0;
  return (
    <section className="flex flex-col gap-3" aria-labelledby="waiting-heading">
      <h2 id="waiting-heading" className="text-base font-semibold">
        {m.waiting}
      </h2>
      {nothing ? (
        <p className="rounded-md border border-line bg-canvas px-4 py-3 text-sm text-muted">{m.nothingWaiting}</p>
      ) : (
        <ul className="divide-y divide-line-muted overflow-hidden rounded-md border border-line bg-canvas">
          {notes?.items.slice(0, 5).map((n) => (
            <li key={n.id} className="flex items-start gap-3 px-4 py-2.5 text-sm">
              <span className="mt-0.5 shrink-0 text-muted">{NOTIFICATION_ICONS[n.type]}</span>
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex flex-wrap items-center gap-1.5">
                  <span className="text-muted">{n.repository}</span>
                  <Link href={notificationHref(n)} className="font-semibold break-words hover:text-accent">
                    {n.subject.title}
                  </Link>
                </span>
                <span className="text-xs text-muted">
                  {n.actor} {NOTIFICATION_TEXT[n.type]} · <RelativeTime value={n.createdAt} />
                </span>
              </span>
            </li>
          ))}
          {issues?.items.slice(0, 5).map((issue) => (
            <li key={`${issue.repository}#${issue.number}`} className="flex items-start gap-3 px-4 py-2.5 text-sm">
              <IssueOpenedIcon className="mt-0.5 shrink-0 text-success" />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex flex-wrap items-center gap-1.5">
                  <span className="text-muted">{issue.repository}</span>
                  <Link href={issueHref(issue.repository, issue.number)} className="font-semibold break-words hover:text-accent">
                    {issue.title}
                  </Link>
                  {issue.labels.map((l) => (
                    <IssueLabel key={l.name} label={l} />
                  ))}
                </span>
                <span className="text-xs text-muted">
                  {fill(m.assigned, { number: issue.number, time: <RelativeTime value={issue.updatedAt} /> })}
                </span>
              </span>
            </li>
          ))}
          {(notes?.total ?? 0) > 5 && (
            <li className="px-4 py-2 text-sm">
              <TextLink href="/notifications" className="inline-flex items-center gap-1.5">
                <BellIcon size={14} /> {m.allUnread(notes?.total ?? 0)}
              </TextLink>
            </li>
          )}
        </ul>
      )}
    </section>
  );
}

/** The repositories with the latest pushes, as cards (ADR-062). */
function RecentWork({ repos }: { repos: RepositoryList["items"] | null }) {
  const m = useMessages().pages.home;
  if (!repos) return null;
  const recent = [...repos]
    .filter((r) => r.pushedAt)
    .sort((a, b) => (b.pushedAt ?? "").localeCompare(a.pushedAt ?? ""))
    .slice(0, 6);
  if (recent.length === 0) return null;
  return (
    <section className="flex flex-col gap-3" aria-labelledby="recent-heading">
      <h2 id="recent-heading" className="text-base font-semibold">
        {m.recentWork}
      </h2>
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {recent.map((r) => (
          <li key={r.id}>
            <Link href={repoHref(r.fullName)} className="group flex h-full flex-col gap-1.5 rounded-md border border-line bg-canvas p-4 transition-colors hover:border-brand">
              <span className="flex items-center gap-2 font-semibold group-hover:text-accent">
                <Avatar name={r.namespace} size={20} square />
                <span className="truncate">{r.fullName}</span>
              </span>
              {r.description && <span className="line-clamp-2 text-sm text-muted">{r.description}</span>}
              <span className="mt-auto text-xs text-muted">
                {fill(m.lastChange, { time: <RelativeTime value={r.pushedAt!} /> })}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

function RecentRepos({ list }: { list: RepositoryList | null }) {
  const m = useMessages().pages.home;
  const [filter, setFilter] = useState("");
  const items = (list?.items ?? []).filter((r) => r.fullName.includes(filter.trim().toLowerCase()));
  return (
    <section className="flex flex-col gap-3" aria-label={m.yourRepos}>
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold">{m.yourRepos}</h2>
        <LinkButton href="/repos/new" variant="primary" size="sm" leading={<RepoIcon />}>
          {m.newShort}
        </LinkButton>
      </div>
      <span className="relative flex items-center">
        <SearchIcon className="pointer-events-none absolute left-2.5 text-muted" />
        <input aria-label={m.filterRepos} className={`${inputClass} pl-8`} placeholder={m.findRepo} value={filter} onChange={(e) => setFilter(e.target.value)} />
      </span>
      {list && list.items.length === 0 && <p className="text-sm text-muted">{m.noRepoAccess}</p>}
      <ul className="flex flex-col gap-1">
        {items.slice(0, 12).map((r) => (
          <li key={r.id}>
            <Link href={repoHref(r.fullName)} className="flex items-center gap-2 rounded-md px-1.5 py-1 text-sm font-medium hover:bg-inset">
              <Avatar name={r.namespace} size={16} square />
              <span className="truncate">{r.fullName}</span>
            </Link>
          </li>
        ))}
      </ul>
      {list && list.total > 12 && (
        <TextLink href="/repos" className="text-xs">
          {m.allRepos(list.total)}
        </TextLink>
      )}
    </section>
  );
}
