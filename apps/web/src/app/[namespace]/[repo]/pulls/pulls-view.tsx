"use client";

import type { PullRequestList } from "@tayyar/shared";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { CheckIcon, MergeIcon, PullRequestClosedIcon, PullRequestDraftIcon, PullRequestIcon } from "@/components/icons";
import { Alert, Box, BoxHeader, BoxList, EmptyState, Label, LinkButton, Pagination, RelativeTime } from "@/components/ui";
import { api } from "@/lib/api";
import { pullHref, pullMessage, pullsApi, pullsHref } from "@/lib/pull";
import { compareHref } from "@/lib/repo";
import { RepoHeader } from "../repo-header";
import { useRepo } from "../use-repo";
import { useMessages } from "@/i18n";

type Item = PullRequestList["items"][number];

function StateIcon({ pr }: { pr: Item }) {
  const m = useMessages();
  if (pr.state === "merged") return <MergeIcon className="text-done" label={m.review.pulls.merged} />;
  if (pr.state === "closed") return <PullRequestClosedIcon className="text-danger" label={m.review.common.closed} />;
  if (pr.isDraft) return <PullRequestDraftIcon className="text-muted" label={m.review.common.draft} />;
  return <PullRequestIcon className="text-success" label={m.review.common.open} />;
}

/** `/<ns>/<repo>/pulls`: open or closed pull requests, newest first (ADR-042). */
export function PullsView() {
  const { info, repo, failure } = useRepo();
  const search = useSearchParams();
  const router = useRouter();
  const state = search.get("state") === "closed" ? "closed" : "open";
  const page = Math.max(1, Number(search.get("page")) || 1);
  const [list, setList] = useState<PullRequestList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fullName = repo?.fullName;
  const m = useMessages();

  useEffect(() => {
    if (!fullName) return;
    api<PullRequestList>(`${pullsApi(fullName)}?${new URLSearchParams({ state, page: String(page) })}`).then(
      (l) => {
        setList(l);
        setError(null);
      },
      (err) => setError(pullMessage(err)),
    );
  }, [fullName, state, page]);

  if (!info) return null;
  if (failure) return <Alert>{failure}</Alert>;
  if (!repo) return null;
  const canCreate = repo.access.permissions.includes("pull_request.create") && !repo.isArchived && !repo.isEmpty;
  const go = (s: "open" | "closed", p = 1) => router.push(`${pullsHref(repo.fullName, s)}${p > 1 ? `${s === "closed" ? "&" : "?"}page=${p}` : ""}`);

  return (
    <>
      <RepoHeader repo={repo} active="pulls" />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-xl font-semibold">{m.review.pulls.heading}</h3>
        {canCreate && (
          <LinkButton href={compareHref(repo.fullName)} size="sm">
            {m.review.pulls.newPull}
          </LinkButton>
        )}
      </div>
      {error && <Alert>{error}</Alert>}
      {list && (
        <Box>
          <BoxHeader className="flex items-center gap-4 text-sm">
            <Link href={pullsHref(repo.fullName, "open")} aria-current={state === "open" ? "page" : undefined} className={`flex items-center gap-1.5 ${state === "open" ? "font-semibold text-fg" : "text-muted hover:text-fg"}`}>
              <PullRequestIcon /> {list.counts.open} {m.review.common.open}
            </Link>
            <Link href={pullsHref(repo.fullName, "closed")} aria-current={state === "closed" ? "page" : undefined} className={`flex items-center gap-1.5 ${state === "closed" ? "font-semibold text-fg" : "text-muted hover:text-fg"}`}>
              <CheckIcon /> {list.counts.closed} {m.review.common.closed}
            </Link>
          </BoxHeader>
          {list.items.length === 0 ? (
            <EmptyState icon={<PullRequestIcon size={24} />} title={state === "open" ? m.review.pulls.noOpen : m.review.pulls.noClosed}>
              {state === "open" && canCreate && <>{m.review.pulls.emptyHint}</>}
            </EmptyState>
          ) : (
            <BoxList aria-label={m.review.pulls.heading}>
              {list.items.map((pr) => (
                <li key={pr.number} data-testid={`pull-${pr.number}`} className="flex items-start gap-3 px-4 py-3 text-sm hover:bg-subtle/60">
                  <span className="mt-0.5">
                    <StateIcon pr={pr} />
                  </span>
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <Link href={pullHref(repo.fullName, pr.number)} className="font-semibold text-fg hover:text-accent">
                        {pr.title}
                      </Link>
                      {pr.isDraft && pr.state === "open" && <Label>{m.review.common.draft}</Label>}
                    </span>
                    <span className="text-xs text-muted">
                      #{pr.number} · {pr.author.username} {m.review.common.opened} <RelativeTime value={pr.createdAt} /> ·{" "}
                      <span className="font-mono">
                        {pr.source} → {pr.target}
                      </span>
                      {pr.state === "merged" && pr.mergedAt && (
                        <>
                          {" "}
                          · {m.review.pulls.mergedAt} <RelativeTime value={pr.mergedAt} />
                        </>
                      )}
                    </span>
                  </div>
                </li>
              ))}
            </BoxList>
          )}
        </Box>
      )}
      {list && list.total > list.pageSize && <Pagination page={list.page} pages={Math.ceil(list.total / list.pageSize)} onPage={(p) => go(state, p)} />}
    </>
  );
}
