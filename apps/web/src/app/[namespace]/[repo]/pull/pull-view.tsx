"use client";

import type { PullCommits, PullRequestDetail } from "@tayyar/shared";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { CommentIcon, CommitIcon, FileIcon, PencilIcon } from "@/components/icons";
import { Alert, Button, Counter, IconButton, RelativeTime, StateLabel, UnderlineNav, inputClass } from "@/components/ui";
import { ApiError, api } from "@/lib/api";
import { issueHref, redirectOf } from "@/lib/issue";
import { pullApi, pullHref, pullMessage, pullState } from "@/lib/pull";
import { CommitTable } from "../commits/commits-view";
import { RepoHeader } from "../repo-header";
import { useRepo } from "../use-repo";
import { useMessages } from "@/i18n";
import { Conversation } from "./conversation";
import { PullFilesTab } from "./review-files";

export type PullTab = "conversation" | "commits" | "files";

/** The pull request of the current page, reloadable after every action. */
function usePull(fullName: string | undefined, number: number | null) {
  const [pr, setPr] = useState<PullRequestDetail | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const router = useRouter();
  const m = useMessages();
  const reload = useCallback(() => {
    if (!fullName || number === null) return Promise.resolve();
    return api<PullRequestDetail>(pullApi(fullName, number)).then(
      (p) => {
        setPr(p);
        setFailure(null);
        setNotFound(false);
      },
      (err) => {
        // One number per repository: an issue number opens the issue (ADR-058 §2).
        if (redirectOf(err) === "issue") router.replace(issueHref(fullName, number));
        else {
          const missing = err instanceof ApiError && err.status === 404;
          setNotFound(missing);
          setFailure(missing ? null : pullMessage(err));
        }
      },
    );
  }, [fullName, number, router]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { pr, setPr, failure: notFound ? m.review.pull.notFound : failure, reload };
}

/** `/<ns>/<repo>/pull/<n>[/commits|/files]` (ADR-042, P6-09). */
export function PullView({ tab }: { tab: PullTab }) {
  const { info, repo, failure: repoFailure } = useRepo();
  const params = useParams<{ number: string }>();
  const number = /^[1-9][0-9]{0,9}$/.test(params.number ?? "") ? Number(params.number) : null;
  const { pr, setPr, failure, reload } = usePull(repo?.fullName, number);
  const m = useMessages();

  if (!info) return null;
  if (repoFailure) return <Alert>{repoFailure}</Alert>;
  if (!repo) return null;
  if (number === null) return <Alert>{m.review.pull.invalidNumber}</Alert>;
  if (failure && !pr) return <Alert>{failure}</Alert>;
  if (!pr) return null;

  const tabs = [
    { key: "conversation", href: pullHref(repo.fullName, pr.number), label: m.review.pull.conversation, icon: <CommentIcon /> },
    { key: "commits", href: pullHref(repo.fullName, pr.number, "commits"), label: m.review.pull.commits, icon: <CommitIcon />, counter: <Counter>{pr.commitCount}</Counter> },
    { key: "files", href: pullHref(repo.fullName, pr.number, "files"), label: m.review.pull.files, icon: <FileIcon /> },
  ];

  return (
    <>
      <RepoHeader repo={repo} active="pulls" />
      <PullHeader fullName={repo.fullName} pr={pr} onChange={setPr} />
      <UnderlineNav label={m.review.pull.tabs} items={tabs} active={tab} />
      {tab === "conversation" && <Conversation repo={repo} pr={pr} reload={reload} />}
      {tab === "commits" && <PullCommitsTab fullName={repo.fullName} pr={pr} />}
      {tab === "files" && <PullFilesTab fullName={repo.fullName} pr={pr} reload={reload} />}
    </>
  );
}

function PullHeader({ fullName, pr, onChange }: { fullName: string; pr: PullRequestDetail; onChange: (p: PullRequestDetail) => void }) {
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const m = useMessages();

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const title = String(new FormData(event.currentTarget).get("title") ?? "").trim();
    if (!title) return;
    setBusy(true);
    try {
      onChange(await api<PullRequestDetail>(pullApi(fullName, pr.number), { method: "PATCH", body: { title } }));
      setEditing(false);
      setError(null);
    } catch (err) {
      setError(pullMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="flex flex-col gap-2 border-b border-line pb-4">
      {editing ? (
        <form onSubmit={save} className="flex flex-wrap items-center gap-2" aria-label={m.review.common.editTitle}>
          <input name="title" defaultValue={pr.title} maxLength={256} required aria-label={m.review.common.title} className={`${inputClass} min-w-0 flex-1 text-lg`} />
          <Button type="submit" variant="secondary" disabled={busy}>
            {m.review.common.save}
          </Button>
          <Button type="button" variant="invisible" onClick={() => setEditing(false)}>
            {m.review.common.cancel}
          </Button>
        </form>
      ) : (
        <div className="flex items-start gap-2">
          <h1 className="min-w-0 flex-1 text-2xl break-words" data-testid="pull-title">
            {pr.title} <span className="font-light text-muted">#{pr.number}</span>
          </h1>
          {pr.viewer.canEdit && <IconButton label={m.review.common.editTitle} icon={<PencilIcon />} onClick={() => setEditing(true)} />}
        </div>
      )}
      {error && <Alert>{error}</Alert>}
      <div className="flex flex-wrap items-center gap-2 text-sm text-muted">
        <StateLabel state={pullState(pr)} />
        {/* ADR-062: short facts instead of one long sentence. */}
        <span className="flex flex-wrap items-center gap-1.5">
          <span className="rounded-md bg-accent-subtle px-1.5 py-0.5 font-mono text-xs text-accent">{pr.source}</span>
          <span aria-hidden>→</span>
          <span className="sr-only">{m.review.pull.fromBranch}</span>
          <span className="rounded-md bg-accent-subtle px-1.5 py-0.5 font-mono text-xs text-accent">{pr.target}</span>
          <span className="sr-only">{m.review.pull.toBranch}</span>
        </span>
        <span aria-hidden>·</span>
        <span>{m.review.pull.commitCount(pr.commitCount)}</span>
        <span aria-hidden>·</span>
        <span>
          <strong className="text-fg">{pr.author.username}</strong> {m.review.common.opened}
        </span>
        {pr.state === "merged" && (
          <>
            <span aria-hidden>·</span>
            <span>
              <strong className="text-fg">{pr.mergedBy?.username}</strong> {m.review.pull.mergedBy} {pr.mergedAt && <RelativeTime value={pr.mergedAt} />}
            </span>
          </>
        )}
      </div>
    </section>
  );
}

function PullCommitsTab({ fullName, pr }: { fullName: string; pr: PullRequestDetail }) {
  const [data, setData] = useState<PullCommits | null>(null);
  const [error, setError] = useState<string | null>(null);
  const m = useMessages();
  useEffect(() => {
    api<PullCommits>(`${pullApi(fullName, pr.number)}/commits`).then(setData, (err) => setError(pullMessage(err)));
  }, [fullName, pr.number, pr.headOid]);
  if (error) return <Alert>{error}</Alert>;
  if (!data) return null;
  if (data.commits.length === 0) return <p className="text-sm text-muted">{m.review.pull.noCommits}</p>;
  return (
    <>
      {data.truncated && <p className="text-xs text-muted">{m.review.pull.commitsTruncated}</p>}
      <CommitTable fullName={fullName} commits={[...data.commits].reverse()} />
    </>
  );
}
