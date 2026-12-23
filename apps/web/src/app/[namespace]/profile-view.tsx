"use client";

import { REPO_PATHS, type ActivityItem, type ActivityKind, type RepositoryList, type UserProfile } from "@tayyar/shared";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { ContributionCalendar } from "@/components/contribution-calendar";
import { RepoListCard } from "@/components/repo-list";
import { CommentIcon, ClockIcon, MergeIcon, PersonIcon, PullRequestIcon, PushIcon, RepoIcon, ShieldIcon, TagIcon } from "@/components/icons";
import { Alert, Avatar, Box, Counter, EmptyState, LinkButton, RelativeTime, Spinner, UnderlineNav } from "@/components/ui";
import { ApiError, api } from "@/lib/api";
import { pullHref } from "@/lib/pull";
import { releaseHref } from "@/lib/release";
import { repoHref } from "@/lib/repo";
import { useRequireSession } from "@/lib/session";
import { useLocale, useMessages } from "@/i18n";
import { fill } from "@/i18n/fill";

const KIND_ICON: Record<ActivityKind, ReactNode> = {
  push: <PushIcon />,
  pull_opened: <PullRequestIcon />,
  pull_merged: <MergeIcon />,
  review: <ShieldIcon />,
  comment: <CommentIcon />,
  release: <TagIcon />,
};

/** Profile tabs (ADR-047 §8): the overview at /<username>, repositories at ?tab=repos. */
export type ProfileTab = "overview" | "repos";
export const profileHref = (username: string, tab: ProfileTab = "overview") => `/${username}${tab === "repos" ? "?tab=repos" : ""}`;

/**
 * Profile (ADR-047): who the person is and what they did, day by day, in the
 * repositories the viewer can read.
 */
export function ProfileView() {
  const username = decodeURIComponent(String(useParams<{ namespace: string }>().namespace ?? ""));
  const tab: ProfileTab = useSearchParams().get("tab") === "repos" ? "repos" : "overview";
  const m = useMessages().pages.profile;
  const info = useRequireSession();
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [repoCount, setRepoCount] = useState<number | null>(null);
  const [error, setError] = useState<"not_found" | "failed" | null>(null);

  useEffect(() => {
    if (!info) return;
    let alive = true;
    api<UserProfile>(`/api/v1/users/${encodeURIComponent(username)}/profile`).then(
      (p) => alive && setProfile(p),
      (err) => alive && setError(err instanceof ApiError && (err.status === 404 || err.status === 400) ? "not_found" : "failed"),
    );
    // Only the count for the tab; the repositories tab loads its own pages.
    api<RepositoryList>(`${REPO_PATHS.repos}?${new URLSearchParams({ namespace: username, page: "1" })}`).then(
      (r) => alive && setRepoCount(r.total),
      () => alive && setRepoCount(null),
    );
    return () => {
      alive = false;
    };
  }, [info, username]);

  if (!info) return null;
  if (error === "not_found")
    return (
      <Box>
        <EmptyState icon={<PersonIcon size={24} />} title={m.notFound}>
          {fill(m.notFoundText, { name: <code>{username}</code> })}
        </EmptyState>
      </Box>
    );
  if (error) return <Alert>{m.loadFailed}</Alert>;
  if (!profile) return <Spinner label={m.loading} />;

  const self = info.user.username === profile.user.username;
  const tabs = [
    { key: "overview", href: profileHref(username), label: m.overview },
    { key: "repos", href: profileHref(username, "repos"), label: m.repos, icon: <RepoIcon />, counter: repoCount !== null ? <Counter>{repoCount}</Counter> : undefined },
  ];
  // Source order is the narrow-screen order (card, tabs, content); from lg the
  // tabs span the top row and the card sits beside the content.
  return (
    <div className="grid gap-6 lg:grid-cols-[260px_minmax(0,1fr)] lg:gap-x-8">
      <ProfileCard user={profile.user} self={self} />
      <div className="border-b border-line lg:col-span-2 lg:row-start-1">
        <UnderlineNav label={m.tabs} items={tabs} active={tab} />
      </div>
      <div className="min-w-0 lg:col-start-2 lg:row-start-2">
        {tab === "repos" ? <RepoListCard title={m.repos} namespace={profile.user.username} /> : <Overview profile={profile} />}
      </div>
    </div>
  );
}

function ProfileCard({ user, self }: { user: UserProfile["user"]; self: boolean }) {
  const m = useMessages().pages.profile;
  const { tag } = useLocale();
  const joined = new Intl.DateTimeFormat(tag, { month: "long", year: "numeric" }).format(new Date(user.joinedAt));
  return (
    <aside className="flex flex-col gap-4 lg:col-start-1 lg:row-start-2">
      <Avatar name={user.username} size={96} />
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{user.displayName}</h1>
        <p className="text-lg text-muted">{user.username}</p>
      </div>
      <p className="flex items-center gap-2 text-sm text-muted">
        <ClockIcon /> {m.joined(joined)}
      </p>
      {self && (
        <LinkButton href="/settings/security" variant="secondary" className="w-full">
          {m.accountSettings}
        </LinkButton>
      )}
    </aside>
  );
}

/** Overview: the contribution calendar, counts by kind, recent activity. */
function Overview({ profile }: { profile: UserProfile }) {
  const m = useMessages().pages.profile;
  const { activity } = profile;
  return (
    <div className="flex flex-col gap-6">
      <section aria-labelledby="contrib-title" className="flex flex-col gap-3">
        <Box>
          <div className="p-5">
            <ContributionCalendar key={activity.to} from={activity.from} to={activity.to} days={activity.days} total={activity.total} />
          </div>
        </Box>
        <ul aria-label={m.byKind} className="flex flex-wrap gap-2">
          {(Object.keys(KIND_ICON) as ActivityKind[]).map((k) => (
            <li key={k} className="flex items-center gap-1.5 rounded-full border border-line bg-canvas px-3 py-1 text-xs">
              <span className="text-muted">{KIND_ICON[k]}</span>
              {m.kinds[k]} <strong className="font-semibold">{activity.byKind[k] ?? 0}</strong>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="recent-title" className="flex flex-col gap-3">
        <h2 id="recent-title" className="text-base font-semibold">
          {m.recent}
        </h2>
        <Box>
          {profile.recent.length === 0 ? (
            <EmptyState title={m.noActivity} />
          ) : (
            <ol className="divide-y divide-line-muted">
              {profile.recent.map((item, i) => (
                <ActivityRow key={i} item={item} />
              ))}
            </ol>
          )}
        </Box>
      </section>
    </div>
  );
}

/** One line of the recent activity: what, where, when. */
export function ActivityRow({ item }: { item: ActivityItem }) {
  const m = useMessages().pages.profile.activity;
  const repo = (
    <Link href={repoHref(item.repository)} className="font-semibold text-accent hover:underline">
      {item.repository}
    </Link>
  );
  const pull = item.pull && (
    <Link href={pullHref(item.repository, item.pull.number)} className="font-semibold text-accent hover:underline">
      #{item.pull.number} {item.pull.title}
    </Link>
  );
  const refs = item.refs.map((r) => (
    <code key={r} className="rounded bg-inset px-1.5 py-0.5 text-xs">
      {r}
    </code>
  ));
  const tag = item.refs[0] && (
    <Link href={releaseHref(item.repository, item.refs[0])} className="font-semibold text-accent hover:underline">
      {item.refs[0]}
    </Link>
  );
  const template = {
    push: m.push,
    pull_opened: m.pullOpened,
    pull_merged: m.pullMerged,
    review: item.reviewState === "APPROVED" ? m.approved : item.reviewState === "CHANGES_REQUESTED" ? m.changesRequested : m.reviewed,
    comment: m.comment,
    release: m.release,
  }[item.kind];
  const text = fill(template, { repo, pull, refs, tag });
  return (
    <li className="flex items-start gap-3 px-4 py-3 text-sm">
      <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-brand-subtle text-fg">{KIND_ICON[item.kind]}</span>
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{text}</span>
      <span className="shrink-0 text-xs text-muted">
        <RelativeTime value={item.at} />
      </span>
    </li>
  );
}
