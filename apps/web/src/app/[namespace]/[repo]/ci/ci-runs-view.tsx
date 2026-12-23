"use client";

import { CI_CONFIG_PATH, CI_LOG_RETENTION_DAYS, CI_RUN_RETENTION_DAYS, ciSuggestedConfig, type CiRunList, type CiRunSummary, type CiStateName } from "@tayyar/shared";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { BranchIcon, CopyIcon, PlayIcon } from "@/components/icons";
import { Alert, Box, BoxList, Button, EmptyState, Pagination, RelativeTime, SelectField } from "@/components/ui";
import { api } from "@/lib/api";
import { CiStateIcon, CI_STATE, ciApi, ciMessage, ciRunHref, duration, EVENT_TEXT } from "@/lib/ci";
import { commitHref, shortOid } from "@/lib/repo";
import { RepoHeader } from "../repo-header";
import { useRepo } from "../use-repo";
import { useLocale, useMessages } from "@/i18n";
import { fill } from "@/i18n/fill";

const FILTERS: (CiStateName | "")[] = ["", "queued", "running", "success", "failure", "error", "cancelled"];
const ACTIVE: CiStateName[] = ["queued", "running"];
const REFRESH_MS = 5000;

/**
 * The CI tab (ADR-060 §12): the repository's runs, newest first. While a
 * run is queued or running the list refreshes itself. Without a
 * configuration on the default branch it offers the suggested one (§14).
 */
export function CiRunsView() {
  const { info, repo, failure } = useRepo();
  const [page, setPage] = useState(1);
  const [state, setState] = useState<CiStateName | "">("");
  const [list, setList] = useState<CiRunList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const t = useMessages().review.ci;

  const load = useCallback(() => {
    if (!repo) return;
    const q = new URLSearchParams({ page: String(page), ...(state ? { state } : {}) });
    api<CiRunList>(`${ciApi(repo.fullName)}/runs?${q}`).then(
      (l) => {
        setList(l);
        setError(null);
      },
      (err) => setError(ciMessage(err)),
    );
  }, [repo, page, state]);
  useEffect(load, [load]);
  const active = list?.items.some((r) => ACTIVE.includes(r.state)) ?? false;
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(load, REFRESH_MS);
    return () => clearInterval(timer);
  }, [active, load]);

  if (!info) return null;
  if (failure) return <Alert>{failure}</Alert>;
  if (!repo) return null;

  return (
    <>
      <RepoHeader repo={repo} active="ci" />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h3 className="text-lg font-semibold">{t.runs}</h3>
        <div className="w-48">
          <SelectField
            label={t.status}
            value={state}
            onChange={(e) => {
              setState(e.target.value as CiStateName | "");
              setPage(1);
            }}
          >
            {FILTERS.map((f) => (
              <option key={f} value={f}>
                {f ? CI_STATE[f].text : t.all}
              </option>
            ))}
          </SelectField>
        </div>
      </div>
      {error && <Alert>{error}</Alert>}
      {list && !list.hasConfig && <Suggested defaultBranch={repo.defaultBranch} />}
      {list && list.items.length === 0 && (list.hasConfig || state) && (
        <Box>
          <EmptyState icon={<PlayIcon size={24} />} title={state ? t.noneInState : t.noneYet}>
            {!state && t.nextPush}
          </EmptyState>
        </Box>
      )}
      {list && list.items.length > 0 && (
        <Box>
          <BoxList aria-label={t.runs}>
            {list.items.map((r) => (
              <RunRow key={r.number} fullName={repo.fullName} run={r} />
            ))}
          </BoxList>
        </Box>
      )}
      {list && list.total > list.pageSize && <Pagination page={list.page} pages={Math.ceil(list.total / list.pageSize)} onPage={setPage} />}
      <p className="text-xs text-muted">
        {t.retention(CI_RUN_RETENTION_DAYS, CI_LOG_RETENTION_DAYS)}
      </p>
    </>
  );
}

function RunRow({ fullName, run }: { fullName: string; run: CiRunSummary }) {
  const took = duration(run.startedAt, run.finishedAt);
  return (
    <li className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm hover:bg-subtle/60">
      <CiStateIcon state={run.state} />
      <span className="min-w-0 flex-1">
        <Link href={ciRunHref(fullName, run.number)} className="font-semibold hover:text-accent hover:underline">
          {run.title || shortOid(run.sha)}
        </Link>
        <span className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-xs text-muted">
          <span>#{run.number}</span>
          <span aria-hidden>·</span>
          <span>{EVENT_TEXT[run.event]}</span>
          {run.pullRequest !== null && <span>(PR #{run.pullRequest})</span>}
          <span aria-hidden>·</span>
          <span>{run.triggeredBy.username}</span>
          <RelativeTime value={run.createdAt} />
        </span>
      </span>
      <span className="flex items-center gap-2 text-xs text-muted">
        <span className="inline-flex max-w-48 items-center gap-1 truncate rounded-md bg-accent-subtle px-1.5 py-0.5 font-mono text-accent" title={run.branch}>
          <BranchIcon size={12} />
          {run.branch}
        </span>
        <Link href={commitHref(fullName, run.sha)} className="font-mono hover:text-accent hover:underline" title={run.sha}>
          {shortOid(run.sha)}
        </Link>
        {took && <span className="w-20 text-right">{took}</span>}
      </span>
    </li>
  );
}

/** No .tayyar/ci.yml on the default branch: what to add, ready to copy (§14). */
function Suggested({ defaultBranch }: { defaultBranch: string }) {
  const [copied, setCopied] = useState(false);
  const t = useMessages().review.ci;
  const config = ciSuggestedConfig(useLocale().locale);
  return (
    <Box aria-label={t.setup}>
      <div className="flex flex-col gap-3 p-4 text-sm">
        <div className="flex items-start gap-3">
          <PlayIcon size={24} className="mt-0.5 text-accent" />
          <div>
            <p className="text-base font-semibold">{t.notSetUp}</p>
            <p className="mt-1 text-muted">
              {fill(t.setupHint, {
                path: <code className="font-mono text-fg">{CI_CONFIG_PATH}</code>,
                branch: <span className="font-mono">{defaultBranch}</span>,
                main: <span className="font-mono">main</span>,
                pkg: <code className="font-mono">package.json</code>,
              })}
            </p>
          </div>
        </div>
        <div className="relative">
          <pre className="overflow-x-auto rounded-md border border-line bg-subtle p-3 font-mono text-xs leading-5" aria-label={t.suggestedConfig}>
            {config}
          </pre>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            className="absolute right-2 top-2"
            leading={<CopyIcon />}
            onClick={() => void navigator.clipboard?.writeText(config).then(() => setCopied(true))}
          >
            {copied ? t.copied : t.copy}
          </Button>
        </div>
      </div>
    </Box>
  );
}
