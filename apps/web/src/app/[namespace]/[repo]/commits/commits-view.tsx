"use client";

import { splitRefPath, type Commit, type CommitList } from "@tayyar/shared";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { BranchIcon, CodeIcon, CommitIcon } from "@/components/icons";
import { Alert, Avatar, Button, EmptyState, RelativeTime } from "@/components/ui";
import { useLocale, useMessages } from "@/i18n";
import { api, messageFor } from "@/lib/api";
import { StatusIcon, STATUS_TEXT } from "@/lib/ci";
import { commitHref, decodeSegments, repoApi, shortOid, treeHref } from "@/lib/repo";
import { useCommitStates } from "../ci/checks";
import { fill } from "@/i18n/fill";
import { RepoHeader } from "../repo-header";
import { useRepo } from "../use-repo";

/**
 * History (Phase 5): `/<ns>/<repo>/commits[/<ref>[/<path>]]` or `?path=`,
 * 50 per page, "older" follows the API cursor.
 */
export function CommitsView() {
  const { info, repo, refs, failure } = useRepo({ refs: true });
  const m = useMessages();
  const params = useParams<{ spec?: string[] }>();
  const search = useSearchParams();
  const location = (() => {
    if (!repo || !refs) return null;
    const segments = decodeSegments(params.spec);
    if (!segments) return null;
    const queryPath = search.get("path") ?? "";
    if (segments.length === 0) return { ref: repo.defaultBranch, path: queryPath };
    const split = splitRefPath(segments, { branches: new Set(refs.branches.map((b) => b.name)), tags: new Set(refs.tags.map((t) => t.name)) });
    return split && { ref: split.ref, path: split.path || queryPath };
  })();

  if (!info) return null;
  if (failure) return <Alert>{failure}</Alert>;
  if (!repo || !refs) return null;

  return (
    <>
      <RepoHeader repo={repo} active="commits" />
      {refs.branches.length === 0 ? (
        <Alert kind="warning">{m.code.repo.empty}</Alert>
      ) : !location ? (
        <Alert>{m.code.repo.refNotFound}</Alert>
      ) : (
        <History key={`${location.ref}\0${location.path}`} fullName={repo.fullName} refName={location.ref} path={location.path} />
      )}
    </>
  );
}

function History({ fullName, refName, path }: { fullName: string; refName: string; path: string }) {
  const t = useMessages().code.history;
  const [pages, setPages] = useState<CommitList[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    api<CommitList>(`${repoApi(fullName)}/commits?${new URLSearchParams({ ref: refName, path })}`).then(
      (page) => setPages([page]),
      (err) => setError(messageFor(err)),
    );
  }, [fullName, refName, path]);

  async function older() {
    const cursor = pages.at(-1)?.nextCursor;
    if (!cursor) return;
    setLoading(true);
    try {
      const next = await api<CommitList>(`${repoApi(fullName)}/commits?${new URLSearchParams({ ref: refName, path, cursor })}`);
      setPages((p) => [...p, next]);
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setLoading(false);
    }
  }

  const commits = pages.flatMap((p) => p.commits);
  return (
    <>
      <h3 className="flex flex-wrap items-center gap-2 text-sm text-muted">
        {fill(t.title, {
          ref: (
            <span className="inline-flex items-center gap-1.5 rounded-md border border-line bg-subtle px-2.5 py-1 font-mono font-semibold text-fg">
              <BranchIcon className="text-muted" />
              {refName}
            </span>
          ),
        })}
        {path && (
          <>
            <span className="text-muted">·</span>
            <Link href={treeHref(fullName, refName, path)} className="font-mono text-accent hover:underline">
              {path}
            </Link>
          </>
        )}
      </h3>
      {error && <Alert>{error}</Alert>}
      {pages.length > 0 && commits.length === 0 && (
        <div className="rounded-md border border-line bg-canvas">
          <EmptyState icon={<CommitIcon size={24} />} title={t.noCommits} />
        </div>
      )}
      {commits.length > 0 && <CommitTable fullName={fullName} commits={commits} />}
      {pages.at(-1)?.nextCursor && (
        <div className="flex justify-center">
          <Button type="button" variant="secondary" disabled={loading} onClick={older}>
            {t.older}
          </Button>
        </div>
      )}
    </>
  );
}

/**
 * Commits grouped by day, newest first; also used by compare and pull
 * requests. Subjects and names are text, never HTML.
 */
export function CommitTable({ fullName, commits }: { fullName: string; commits: Commit[] }) {
  const m = useMessages();
  const t = m.code.history;
  const { tag } = useLocale();
  const dayFormat = new Intl.DateTimeFormat(tag, { day: "numeric", month: "long", year: "numeric" });
  const states = useCommitStates(
    fullName,
    commits.map((c) => c.oid),
  );
  const groups: { day: string; commits: Commit[] }[] = [];
  for (const c of commits) {
    const day = dayFormat.format(new Date(c.authoredAt));
    if (groups.at(-1)?.day !== day) groups.push({ day, commits: [] });
    groups.at(-1)!.commits.push(c);
  }
  return (
    <div className="flex flex-col gap-4">
      {groups.map((g) => (
        <section key={g.day} className="relative flex flex-col gap-2 pl-6">
          <span className="absolute bottom-0 left-[7px] top-6 w-px bg-line" aria-hidden />
          <h4 className="flex items-center gap-2 text-sm text-muted">
            <CommitIcon className="absolute left-0 bg-canvas" />
            {t.day(g.day)}
          </h4>
          <ul className="divide-y divide-line-muted overflow-hidden rounded-md border border-line bg-canvas text-sm" aria-label={t.list}>
            {g.commits.map((c) => (
              <li key={c.oid} className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 hover:bg-subtle/60">
                <span className="min-w-0 flex-1">
                  <Link href={commitHref(fullName, c.oid)} className="font-semibold hover:text-accent hover:underline">
                    {c.subject || m.code.repo.noMessage}
                  </Link>
                  <span className="mt-0.5 flex items-center gap-1.5 text-xs text-muted">
                    <Avatar name={c.authorName} size={16} />
                    {fill(m.code.commit.committed, { name: <span className="font-medium text-fg">{c.authorName}</span>, time: <RelativeTime value={c.authoredAt} /> })}
                  </span>
                </span>
                <span className="flex items-center gap-1">
                  {states.get(c.oid) && (
                    <span className="mr-1">
                      <StatusIcon state={states.get(c.oid)!} label={t.ci(STATUS_TEXT[states.get(c.oid)!].toLowerCase())} />
                    </span>
                  )}
                  <Link
                    href={commitHref(fullName, c.oid)}
                    className="rounded-md border border-line bg-subtle px-2 py-0.5 font-mono text-xs hover:border-accent-emphasis hover:text-accent"
                    title={c.oid}
                  >
                    {shortOid(c.oid)}
                  </Link>
                  <Link
                    href={treeHref(fullName, c.oid)}
                    className="rounded-md p-1.5 text-muted hover:bg-inset hover:text-fg"
                    title={t.filesTitle}
                    aria-label={t.filesLabel(shortOid(c.oid))}
                  >
                    <CodeIcon />
                  </Link>
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
