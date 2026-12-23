"use client";

import { CommitIdParamSchema, type CommitDetail } from "@tayyar/shared";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { DiffView } from "@/components/diff-view";
import { CodeIcon } from "@/components/icons";
import { Alert, Avatar, LinkButton, RelativeTime } from "@/components/ui";
import { useMessages } from "@/i18n";
import { api, messageFor } from "@/lib/api";
import { commitHref, repoApi, shortOid, treeHref } from "@/lib/repo";
import { ChecksBox } from "../ci/checks";
import { fill } from "@/i18n/fill";
import { RepoHeader } from "../repo-header";
import { useRepo } from "../use-repo";

/** `/<ns>/<repo>/commit/<sha>`: message, people, parents and the diff against the first parent. */
export function CommitView() {
  const { info, repo, failure } = useRepo();
  const m = useMessages();
  const t = m.code.commit;
  const { sha } = useParams<{ sha: string }>();
  const valid = CommitIdParamSchema.safeParse(sha).success;
  const [detail, setDetail] = useState<CommitDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!repo || !valid) return;
    api<CommitDetail>(`${repoApi(repo.fullName)}/commits/${sha}`).then(setDetail, (err) => setError(messageFor(err)));
  }, [repo, sha, valid]);

  if (!info) return null;
  if (failure) return <Alert>{failure}</Alert>;
  if (!repo) return null;
  const c = detail?.commit;
  return (
    <>
      <RepoHeader repo={repo} active="commits" />
      {!valid && <Alert>{t.invalid}</Alert>}
      {error && <Alert>{error}</Alert>}
      {c && detail && (
        <>
          <section className="overflow-hidden rounded-md border border-line bg-canvas" aria-label="Commit">
            <div className="flex flex-col gap-2 p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <h3 className="min-w-0 break-words text-lg font-semibold">{c.subject || m.code.repo.noMessage}</h3>
                <LinkButton href={treeHref(repo.fullName, c.oid)} size="sm" leading={<CodeIcon />}>
                  {t.browse}
                </LinkButton>
              </div>
              {c.message.includes("\n") && (
                <pre className="whitespace-pre-wrap font-mono text-xs leading-5 text-muted" data-testid="commit-body">
                  {c.message.slice(c.message.indexOf("\n") + 1).replace(/^\n+/, "")}
                </pre>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line bg-subtle px-4 py-2.5 text-xs text-muted">
              <span className="flex items-center gap-1.5">
                <Avatar name={c.authorName} size={20} />
                {fill(t.committed, { name: <span className="font-semibold text-fg">{c.authorName}</span>, time: <RelativeTime value={c.authoredAt} /> })}
                {(c.committerName !== c.authorName || c.committerEmail !== c.authorEmail) && (
                  <>
                    {" "}
                    {fill(t.committedBy, { name: <span className="font-semibold text-fg">{c.committerName}</span> })}
                  </>
                )}
              </span>
              <span className="ml-auto flex flex-wrap items-center gap-3 font-mono">
                <span>
                  {t.parents(c.parents.length)}{" "}
                  {c.parents.map((p, i) => (
                    <span key={p}>
                      {i > 0 && " + "}
                      <Link href={commitHref(repo.fullName, p)} className="text-accent hover:underline">
                        {shortOid(p)}
                      </Link>
                    </span>
                  ))}
                  {c.parents.length === 0 && t.noParent}
                </span>
                <span title={c.oid}>
                  commit <span className="text-fg">{c.oid}</span>
                </span>
              </span>
            </div>
          </section>
          <ChecksBox fullName={repo.fullName} sha={c.oid} />
          {c.parents.length > 1 && <p className="text-xs text-muted">{t.mergeNote}</p>}
          <DiffView diff={detail.diff} />
        </>
      )}
    </>
  );
}
