"use client";

import { COMMIT_STATUS_BATCH_MAX, type CommitStatusBatch, type CommitStatuses, type CommitStatusStateName } from "@tayyar/shared";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Box } from "@/components/ui";
import { api } from "@/lib/api";
import { StatusIcon, STATUS_TEXT } from "@/lib/ci";
import { repoApi } from "@/lib/repo";
import { useMessages } from "@/i18n";

const REFRESH_MS = 5000;

/** Only same-site paths and http(s) links; anything else is shown without a link. */
function safeTarget(url: string | null): { href: string; internal: boolean } | null {
  if (!url) return null;
  if (url.startsWith("/") && !url.startsWith("//")) return { href: url, internal: true };
  return /^https?:\/\//i.test(url) ? { href: url, internal: false } : null;
}

/**
 * "Checks" on a pull request (ADR-060 §9-10): the latest status of each
 * context on the head commit, refreshed while any is pending. Nothing is
 * shown for a commit without statuses.
 */
export function ChecksBox({ fullName, sha, onChange }: { fullName: string; sha: string; onChange?: () => void }) {
  const [data, setData] = useState<CommitStatuses | null>(null);
  const m = useMessages();
  // The merge box reads the same checks: tell the page when the combined state moves.
  const last = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (!data) return;
    if (last.current !== undefined && last.current !== data.state) onChange?.();
    last.current = data.state;
  }, [data, onChange]);
  const load = useCallback(() => {
    api<CommitStatuses>(`${repoApi(fullName)}/commits/${sha}/statuses`).then(setData, () => setData(null));
  }, [fullName, sha]);
  useEffect(load, [load]);
  const pending = data?.state === "pending";
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(load, REFRESH_MS);
    return () => clearInterval(timer);
  }, [pending, load]);

  if (!data || data.state === null) return null;
  const counts = data.statuses.reduce<Record<string, number>>((acc, s) => ({ ...acc, [s.state]: (acc[s.state] ?? 0) + 1 }), {});
  return (
    <Box aria-label={m.review.checks.label}>
      <div className="flex items-center gap-2 border-b border-line bg-subtle px-4 py-2.5 text-sm">
        <StatusIcon state={data.state} />
        <span className="font-semibold">{m.review.checks.label}</span>
        <span className="text-muted">
          {m.review.checks.summary[data.state]}
          {" ("}
          {(["success", "pending", "failure", "error"] as const)
            .filter((s) => counts[s])
            .map((s) => `${counts[s]} ${STATUS_TEXT[s].toLowerCase()}`)
            .join(", ")}
          {")"}
        </span>
      </div>
      <ul className="divide-y divide-line-muted text-sm">
        {data.statuses.map((s) => {
          const target = safeTarget(s.targetUrl);
          return (
            <li key={s.context} className="flex items-center gap-2 px-4 py-2">
              <StatusIcon state={s.state} />
              <span className="font-mono font-medium">{s.context}</span>
              <span className="min-w-0 flex-1 truncate text-muted">{s.description}</span>
              {target &&
                (target.internal ? (
                  <Link href={target.href} className="text-accent hover:underline">
                    {m.review.checks.details}
                  </Link>
                ) : (
                  <a href={target.href} rel="noopener noreferrer nofollow" className="text-accent hover:underline">
                    {m.review.checks.details}
                  </a>
                ))}
            </li>
          );
        })}
      </ul>
    </Box>
  );
}

/** The combined state of each listed commit that has statuses, in one request per 100 commits. */
export function useCommitStates(fullName: string, shas: string[]): Map<string, CommitStatusStateName> {
  const [states, setStates] = useState<Map<string, CommitStatusStateName>>(new Map());
  const key = shas.join(",");
  useEffect(() => {
    let live = true;
    const list = key ? key.split(",") : [];
    const parts: string[][] = [];
    for (let i = 0; i < list.length; i += COMMIT_STATUS_BATCH_MAX) parts.push(list.slice(i, i + COMMIT_STATUS_BATCH_MAX));
    Promise.all(parts.map((p) => api<CommitStatusBatch>(`${repoApi(fullName)}/commit-statuses?${new URLSearchParams({ shas: p.join(",") })}`))).then(
      (results) => {
        if (live) setStates(new Map(results.flatMap((r) => r.items.map((i) => [i.sha, i.state] as const))));
      },
      () => undefined, // icons are extra: the list works without them
    );
    return () => {
      live = false;
    };
  }, [fullName, key]);
  return states;
}
