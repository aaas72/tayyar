"use client";

import { ISSUE_QUERY_MIN, type IssueList, type LabelList } from "@tayyar/shared";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { CheckCircleIcon, CheckIcon, ChevronLeftIcon, CommentIcon, IssueOpenedIcon, IssueSkippedIcon, SearchIcon, TagIcon } from "@/components/icons";
import { IssueLabel } from "@/components/issue-label";
import { Alert, Avatar, Box, BoxHeader, BoxList, EmptyState, LinkButton, Menu, MenuDivider, MenuHeading, Pagination, RelativeTime, inputClass, menuItemClass } from "@/components/ui";
import { api } from "@/lib/api";
import { issueMessage, issuesApi, issuesHref, labelsApi, labelsHref, newIssueHref } from "@/lib/issue";
import { RepoHeader } from "../repo-header";
import { useRepo } from "../use-repo";
import { IssuePanel } from "./[number]/issue-view";
import { useMessages } from "@/i18n";

type Item = IssueList["items"][number];
const SORTS = ["newest", "oldest", "updated", "comments"] as const;
type Sort = (typeof SORTS)[number];
/** The URL keeps the filters and the selected issue, so a view can be shared. */
const KEYS = ["state", "labels", "assignee", "author", "q", "sort", "page", "issue"] as const;
type Key = (typeof KEYS)[number];

export function IssueStateIcon({ issue }: { issue: Pick<Item, "state" | "closeReason"> }) {
  const m = useMessages();
  if (issue.state === "open") return <IssueOpenedIcon className="text-success" label={m.review.common.open} />;
  if (issue.closeReason === "not_planned") return <IssueSkippedIcon className="text-muted" label={m.review.issues.closedNotPlanned} />;
  return <CheckCircleIcon className="text-done" label={m.review.issues.closedCompleted} />;
}

/**
 * `/<ns>/<repo>/issues`: split view like an inbox (ADR-058 §12, layout C).
 * A narrow list on the left, the selected issue on the right (the first one
 * when none is chosen), so issues can be read and triaged without leaving
 * the list. On narrow screens the list and the selected issue take turns.
 * The full issue page stays at `/issues/<n>`.
 */
export function IssuesView() {
  const { info, repo, failure, reload: reloadRepo } = useRepo();
  const search = useSearchParams();
  const router = useRouter();
  const current = Object.fromEntries(KEYS.map((k) => [k, search.get(k) ?? ""])) as Record<Key, string>;
  const state = current.state === "closed" ? "closed" : "open";
  const sort: Sort = (SORTS as readonly string[]).includes(current.sort) ? (current.sort as Sort) : "newest";
  const chosenLabels = current.labels ? current.labels.split(",").filter(Boolean) : [];
  const chosen = /^[1-9][0-9]{0,9}$/.test(current.issue) ? Number(current.issue) : null;
  const [list, setList] = useState<IssueList | null>(null);
  const [labels, setLabels] = useState<LabelList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fullName = repo?.fullName;
  const m = useMessages();
  const t = m.review.issues;
  // Choosing an issue does not reload the list.
  const listQuery = (() => {
    const params = new URLSearchParams(search.toString());
    params.delete("issue");
    params.set("state", state);
    if ((params.get("q") ?? "").trim().length < ISSUE_QUERY_MIN) params.delete("q");
    return params.toString();
  })();

  const loadList = useCallback(() => {
    if (!fullName) return;
    api<IssueList>(`${issuesApi(fullName)}?${listQuery}`).then(
      (l) => {
        setList(l);
        setError(null);
      },
      (err) => setError(issueMessage(err)),
    );
  }, [fullName, listQuery]);
  useEffect(loadList, [loadList]);
  useEffect(() => {
    if (fullName) api<LabelList>(labelsApi(fullName)).then(setLabels, () => setLabels(null));
  }, [fullName]);
  /** A change in the open issue: the list and the menu's open counter follow. */
  const onChanged = useCallback(() => {
    loadList();
    reloadRepo();
  }, [loadList, reloadRepo]);

  if (!info) return null;
  if (failure) return <Alert>{failure}</Alert>;
  if (!repo) return null;
  const canCreate = repo.access.permissions.includes("issue.create") && !repo.isArchived;
  const me = info.user.username;
  /** Same view with some changes; a filter change goes back to page 1 and the first issue. */
  const href = (change: Partial<Record<Key, string>>) =>
    issuesHref(repo.fullName, { ...current, state: current.state === "closed" ? "closed" : "", page: "", issue: "", ...change });
  const pageParam = list && list.page > 1 ? String(list.page) : "";
  const select = (n: number) => href({ page: pageParam, issue: String(n) });
  const toggleLabel = (name: string) => {
    const on = chosenLabels.some((s) => s.toLowerCase() === name.toLowerCase());
    return href({ labels: (on ? chosenLabels.filter((s) => s.toLowerCase() !== name.toLowerCase()) : [...chosenLabels, name]).join(",") });
  };
  const filtered = Boolean(current.labels || current.assignee || current.author || current.q);
  const selected = chosen ?? list?.items[0]?.number ?? null;

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const q = String(new FormData(event.currentTarget).get("q") ?? "").trim();
    router.push(href({ q }));
  }

  const listColumn = list && (
    <div className={`${chosen ? "hidden lg:flex" : "flex"} min-w-0 flex-col gap-3 lg:sticky lg:top-4 lg:max-h-[calc(100vh-2rem)]`}>
      <Box className="flex min-h-0 flex-col">
        <BoxHeader className="gap-3">
          <Link href={href({ state: "" })} aria-current={state === "open" ? "page" : undefined} className={`flex items-center gap-1.5 ${state === "open" ? "font-semibold text-fg" : "text-muted hover:text-fg"}`}>
            <IssueOpenedIcon /> {list.counts.open} {m.review.common.open}
          </Link>
          <Link href={href({ state: "closed" })} aria-current={state === "closed" ? "page" : undefined} className={`flex items-center gap-1.5 ${state === "closed" ? "font-semibold text-fg" : "text-muted hover:text-fg"}`}>
            <CheckIcon /> {list.counts.closed} {m.review.common.closed}
          </Link>
          <span className="flex-1" />
          <Dropdown label={t.filter} active={filtered}>
            <MenuHeading>{t.assignee}</MenuHeading>
            <Item href={href({ assignee: "" })} on={!current.assignee}>
              {t.everyone}
            </Item>
            <Item href={href({ assignee: me })} on={current.assignee === me}>
              {t.assignedToMe}
            </Item>
            <Item href={href({ assignee: "none" })} on={current.assignee === "none"}>
              {t.unassigned}
            </Item>
            {current.assignee && current.assignee !== me && current.assignee !== "none" && (
              <Item href={href({ assignee: current.assignee })} on>
                {current.assignee}
              </Item>
            )}
            <MenuDivider />
            <MenuHeading>{t.author}</MenuHeading>
            <Item href={href({ author: "" })} on={!current.author}>
              {t.everyone}
            </Item>
            <Item href={href({ author: me })} on={current.author === me}>
              {t.createdByMe}
            </Item>
            {current.author && current.author !== me && (
              <Item href={href({ author: current.author })} on>
                {current.author}
              </Item>
            )}
            <MenuDivider />
            <MenuHeading>{t.labelFilter}</MenuHeading>
            {labels && labels.items.length === 0 && <MenuHeading>{m.review.common.noLabelsInRepo}</MenuHeading>}
            {labels?.items.map((l) => (
              <Item key={l.id} href={toggleLabel(l.name)} on={chosenLabels.some((s) => s.toLowerCase() === l.name.toLowerCase())}>
                <IssueLabel label={l} />
              </Item>
            ))}
          </Dropdown>
          <Dropdown label={t.sort} active={false}>
            {SORTS.map((s) => (
              <Item key={s} href={href({ sort: s === "newest" ? "" : s })} on={sort === s}>
                {t.sorts[s]}
              </Item>
            ))}
          </Dropdown>
        </BoxHeader>
        <BoxList aria-label={t.list} className="min-h-0 overflow-y-auto">
          {list.items.map((issue) => (
            <IssueRow key={issue.number} issue={issue} href={select(issue.number)} selected={issue.number === selected} />
          ))}
        </BoxList>
      </Box>
      {list.total > list.pageSize && <Pagination page={list.page} pages={Math.ceil(list.total / list.pageSize)} onPage={(p) => router.push(href({ page: p > 1 ? String(p) : "" }))} />}
    </div>
  );

  return (
    <>
      <RepoHeader repo={repo} active="issues" />
      <div className={`${chosen ? "hidden lg:flex" : "flex"} flex-wrap items-center gap-2`}>
        <form onSubmit={submitSearch} role="search" className="relative flex min-w-56 flex-1 items-center">
          <SearchIcon className="pointer-events-none absolute left-2.5 text-muted" />
          <input
            key={current.q}
            type="search"
            name="q"
            defaultValue={current.q}
            aria-label={t.search}
            placeholder={t.searchPlaceholder(ISSUE_QUERY_MIN)}
            minLength={ISSUE_QUERY_MIN}
            maxLength={100}
            className={`${inputClass} pl-8`}
          />
        </form>
        {filtered && (
          <Link href={issuesHref(repo.fullName, state === "closed" ? { state: "closed" } : undefined)} className="text-sm text-muted hover:text-accent">
            {t.clearFilters}
          </Link>
        )}
        <LinkButton href={labelsHref(repo.fullName)} variant="secondary" size="sm" leading={<TagIcon />}>
          {m.review.common.labels}
        </LinkButton>
        {canCreate && (
          <LinkButton href={newIssueHref(repo.fullName)} size="sm">
            {t.newIssue}
          </LinkButton>
        )}
      </div>
      {error && <Alert>{error}</Alert>}
      {list && list.items.length === 0 && !chosen ? (
        <Box>
          <EmptyState icon={<IssueOpenedIcon size={24} />} title={filtered ? t.noMatch : state === "open" ? t.noOpen : t.noClosed}>
            {!filtered && state === "open" && canCreate && <>{t.emptyHint}</>}
          </EmptyState>
        </Box>
      ) : (
        list && (
          <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,24rem)_minmax(0,1fr)]">
            {listColumn}
            {selected !== null && (
              <section aria-label={t.selected} className={`${chosen ? "flex" : "hidden lg:flex"} min-w-0 flex-col gap-4`}>
                <Link href={href({ page: pageParam })} className="flex items-center gap-1 self-start text-sm text-muted hover:text-accent lg:hidden">
                  <ChevronLeftIcon /> {t.backToList}
                </Link>
                <IssuePanel key={selected} repo={repo} number={selected} me={me} compact onChanged={onChanged} />
              </section>
            )}
          </div>
        )
      )}
    </>
  );
}

function Dropdown({ label, active, children }: { label: string; active: boolean; children: ReactNode }) {
  return (
    <Menu label={label} width="w-64" summary={<span className={active ? "font-semibold text-fg" : "text-muted hover:text-fg"}>{label} ▾</span>} summaryClassName="px-1 py-0.5">
      <div className="max-h-96 overflow-y-auto">{children}</div>
    </Menu>
  );
}

function Item({ href, on, children }: { href: string; on: boolean; children: ReactNode }) {
  return (
    <Link href={href} className={menuItemClass} aria-current={on ? "true" : undefined}>
      <span className="w-4 shrink-0">{on && <CheckIcon />}</span>
      {children}
    </Link>
  );
}

/** A compact row: state, title, number, age and labels; assignees and comments on the right. */
function IssueRow({ issue, href, selected }: { issue: Item; href: string; selected: boolean }) {
  const t = useMessages().review.issues;
  return (
    <li
      data-testid={`issue-${issue.number}`}
      className={`relative flex items-start gap-2.5 px-3 py-2.5 text-sm ${selected ? "bg-accent-subtle shadow-[inset_3px_0_0_var(--color-accent-emphasis)]" : "hover:bg-subtle"}`}
    >
      <span className="mt-0.5">
        <IssueStateIcon issue={issue} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        {/* The title link covers the row; the row reads as the title. */}
        <Link href={href} aria-current={selected ? "true" : undefined} className="font-semibold break-words text-fg after:absolute after:inset-0 hover:text-accent">
          {issue.title}
        </Link>
        <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
          #{issue.number} · <RelativeTime value={issue.state === "closed" && issue.closedAt ? issue.closedAt : issue.createdAt} />
          {issue.labels.map((l) => (
            <IssueLabel key={l.name} label={l} />
          ))}
        </span>
      </div>
      <span className="flex shrink-0 flex-col items-end gap-1">
        {issue.assignees.length > 0 && (
          <span className="flex -space-x-1.5" aria-label={t.assigneesOf(issue.assignees.map((a) => a.username).join(", "))}>
            {issue.assignees.slice(0, 3).map((a) => (
              <span key={a.username} title={a.username} className="rounded-full ring-2 ring-canvas">
                <Avatar name={a.username} size={16} />
              </span>
            ))}
          </span>
        )}
        {issue.commentCount > 0 && (
          <span className="flex items-center gap-1 text-xs text-muted" aria-label={t.commentCount(issue.commentCount)}>
            <CommentIcon size={12} /> {issue.commentCount}
          </span>
        )}
      </span>
    </li>
  );
}
