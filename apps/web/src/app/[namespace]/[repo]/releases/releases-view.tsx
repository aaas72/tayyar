"use client";

import type { Release, ReleaseList, Repository } from "@tayyar/shared";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { CommitIcon, DownloadIcon, PencilIcon, PlusIcon, TagIcon, TrashIcon } from "@/components/icons";
import { Markdown } from "@/components/markdown";
import { Alert, Avatar, Box, Button, EmptyState, Label, LinkButton, Pagination, RelativeTime } from "@/components/ui";
import { useMessages } from "@/i18n";
import { api } from "@/lib/api";
import { downloadHref, editReleaseHref, newReleaseHref, releaseHref, releaseMessage, releasesHref } from "@/lib/release";
import { commitHref, repoApi, shortOid, treeHref } from "@/lib/repo";
import { fill } from "@/i18n/fill";
import { RepoHeader } from "../repo-header";
import { ReleaseTabs } from "../tags/tags-view";
import { useRepo } from "../use-repo";

const releaseApi = (fullName: string, tag: string) => `${repoApi(fullName)}/releases/${encodeURIComponent(tag)}`;

/**
 * Releases (Phase 8, ADR-044 §4-6): drafts first (only release.manage
 * holders get them), then the newest published. Notes are sanitized
 * Markdown; every release offers its source as zip and tar.gz.
 */
export function ReleasesView() {
  const { info, repo, failure } = useRepo();
  const t = useMessages().code.releases;
  const [page, setPage] = useState(1);
  const [list, setList] = useState<ReleaseList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(() => {
    if (!repo) return;
    api<ReleaseList>(`${repoApi(repo.fullName)}/releases?${new URLSearchParams({ page: String(page) })}`).then(setList, (err) => setError(releaseMessage(err)));
  }, [repo, page]);
  useEffect(load, [load]);

  if (!info) return null;
  if (failure) return <Alert>{failure}</Alert>;
  if (!repo) return null;
  const canWrite = Boolean(list?.canManage) && !repo.isArchived;

  return (
    <>
      <RepoHeader repo={repo} active="releases" />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <ReleaseTabs fullName={repo.fullName} active="releases" />
        {canWrite && (
          <LinkButton href={newReleaseHref(repo.fullName)} variant="primary" leading={<PlusIcon />}>
            {t.newRelease}
          </LinkButton>
        )}
      </div>
      {error && <Alert>{error}</Alert>}
      {notice && <Alert kind="success">{notice}</Alert>}
      {list && list.items.length === 0 && (
        <Box>
          <EmptyState icon={<TagIcon size={24} />} title={t.emptyTitle}>
            {fill(t.emptyBody, { example: <code className="font-mono">v1.0.0</code> })}
          </EmptyState>
        </Box>
      )}
      <div className="flex flex-col gap-5">
        {list?.items.map((r) => (
          <ReleaseCard
            key={r.tagName}
            repo={repo}
            release={r}
            canWrite={canWrite}
            onChanged={(message) => {
              setNotice(message);
              setError(null);
              load();
            }}
            onError={setError}
          />
        ))}
      </div>
      {list && list.total > list.pageSize && <Pagination page={list.page} pages={Math.ceil(list.total / list.pageSize)} onPage={setPage} />}
    </>
  );
}

/** One release: /<ns>/<repo>/releases/tag/<tag>. */
export function ReleaseDetail() {
  const { info, repo, failure } = useRepo();
  const m = useMessages();
  const params = useParams<{ tag: string }>();
  const router = useRouter();
  const tag = decodeURIComponent(params.tag ?? "");
  const [release, setRelease] = useState<Release | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(() => {
    if (!repo) return;
    api<Release>(releaseApi(repo.fullName, tag)).then(setRelease, (err) => setError(releaseMessage(err)));
  }, [repo, tag]);
  useEffect(load, [load]);

  if (!info) return null;
  if (failure) return <Alert>{failure}</Alert>;
  if (!repo) return null;
  const canWrite = repo.access.permissions.includes("release.manage") && !repo.isArchived;
  return (
    <>
      <RepoHeader repo={repo} active="releases" />
      <nav aria-label={m.code.repo.location} className="text-sm">
        <Link href={releasesHref(repo.fullName)} className="text-accent hover:underline">
          {m.code.releases.releases}
        </Link>
        <span className="text-muted"> / </span>
        <span className="font-mono">{tag}</span>
      </nav>
      {error && <Alert>{error}</Alert>}
      {notice && <Alert kind="success">{notice}</Alert>}
      {release && (
        <ReleaseCard
          repo={repo}
          release={release}
          canWrite={canWrite}
          detail
          onChanged={(message, deleted) => {
            if (deleted) router.push(releasesHref(repo.fullName));
            else {
              setNotice(message);
              load();
            }
          }}
          onError={setError}
        />
      )}
    </>
  );
}

function ReleaseCard({
  repo,
  release: r,
  canWrite,
  detail = false,
  onChanged,
  onError,
}: {
  repo: Repository;
  release: Release;
  canWrite: boolean;
  detail?: boolean;
  onChanged: (message: string, deleted?: boolean) => void;
  onError: (message: string) => void;
}) {
  const t = useMessages().code.releases;
  const [busy, setBusy] = useState(false);
  const ref = r.tagExists ? r.tagName : r.targetOid;

  async function act(action: () => Promise<unknown>, message: string, deleted = false) {
    setBusy(true);
    try {
      await action();
      onChanged(message, deleted);
    } catch (err) {
      onError(releaseMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className="flex flex-col overflow-hidden rounded-md border border-line md:flex-row" aria-label={t.card(r.tagName)} data-testid={`release-${r.tagName}`}>
      <aside className="flex flex-row flex-wrap gap-3 border-b border-line bg-subtle px-4 py-3 text-sm md:w-56 md:flex-col md:border-b-0 md:border-r">
        <span className="text-muted">{r.publishedAt ? <RelativeTime value={r.publishedAt} /> : t.unpublished}</span>
        <Link href={treeHref(repo.fullName, ref)} className="flex items-center gap-1.5 font-mono text-[13px] hover:text-accent hover:underline">
          <TagIcon className="text-muted" /> {r.tagName}
        </Link>
        <Link href={commitHref(repo.fullName, r.targetOid)} className="flex items-center gap-1.5 font-mono text-xs text-muted hover:text-accent hover:underline">
          <CommitIcon /> {shortOid(r.targetOid)}
        </Link>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col gap-3 p-4">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-1.5">
            <h3 className="text-xl font-semibold break-words">
              {detail ? r.title : (
                <Link href={releaseHref(repo.fullName, r.tagName)} className="hover:text-accent hover:underline">
                  {r.title}
                </Link>
              )}
            </h3>
            <span className="flex flex-wrap items-center gap-1.5">
              {r.latest && <Label tone="success">{t.latest}</Label>}
              {r.prerelease && <Label tone="attention">{t.prerelease}</Label>}
              {r.draft && <Label>{t.draft}</Label>}
              {!r.tagExists && <Label tone="attention">{r.draft ? t.tagOnPublish : t.tagMissing}</Label>}
            </span>
          </div>
          {canWrite && (
            <span className="flex items-center gap-1">
              {r.draft && (
                <Button
                  size="sm"
                  variant="primary"
                  disabled={busy}
                  onClick={() => void act(() => api(`${releaseApi(repo.fullName, r.tagName)}/publish`, { method: "POST" }), t.published(r.tagName))}
                >
                  {t.publish}
                </Button>
              )}
              <LinkButton href={editReleaseHref(repo.fullName, r.tagName)} size="sm" variant="invisible" leading={<PencilIcon />}>
                {t.edit}
              </LinkButton>
              <Button
                size="sm"
                variant="invisible"
                className="hover:text-danger"
                disabled={busy}
                leading={<TrashIcon />}
                onClick={() => {
                  if (!window.confirm(t.confirmDelete(r.tagName))) return;
                  void act(() => api(releaseApi(repo.fullName, r.tagName), { method: "DELETE" }), t.deleted(r.tagName), true);
                }}
              >
                {t.delete}
              </Button>
            </span>
          )}
        </header>
        <p className="flex items-center gap-1.5 text-xs text-muted">
          <Avatar name={r.author.displayName} size={16} />
          {fill(r.draft ? t.draftedBy : t.publishedBy, { name: <span className="font-medium text-fg">{r.author.displayName}</span> })}
        </p>
        {r.notes ? (
          <div className="border-t border-line-muted pt-3">
            <Markdown>{r.notes}</Markdown>
          </div>
        ) : (
          <p className="text-sm italic text-muted">{t.noNotes}</p>
        )}
        <section className="rounded-md border border-line-muted bg-canvas" aria-label={t.assets}>
          <h4 className="border-b border-line-muted bg-subtle px-3 py-1.5 text-xs font-semibold">{t.assets}</h4>
          <ul className="divide-y divide-line-muted text-sm">
            {(["zip", "tar.gz"] as const).map((format) => (
              <li key={format}>
                <a href={downloadHref(repo.fullName, ref, format)} download className="flex items-center gap-2 px-3 py-1.5 hover:bg-subtle hover:text-accent">
                  <DownloadIcon className="text-muted" /> {t.sourceCode(format)}
                </a>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </article>
  );
}
