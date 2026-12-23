"use client";

import { TAG_LIST_LIMIT, isValidRefName, type Refs, type Tag, type TagList } from "@tayyar/shared";
import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { DownloadIcon, TagIcon, TrashIcon } from "@/components/icons";
import { Alert, Avatar, Box, BoxHeader, Button, EmptyState, Field, IconButton, Label, LinkButton, RelativeTime, SelectField, TextArea, UnderlineNav } from "@/components/ui";
import { useMessages } from "@/i18n";
import { api } from "@/lib/api";
import { downloadHref, newReleaseHref, releaseHref, releaseMessage, releasesHref, tagsHref } from "@/lib/release";
import { commitHref, repoApi, shortOid, treeHref } from "@/lib/repo";
import { fill } from "@/i18n/fill";
import { RepoHeader } from "../repo-header";
import { useRepo } from "../use-repo";

/**
 * Tags (Phase 8, ADR-044 §1-3): every tag with its commit, tagger and
 * release; annotated tag creation and deletion for tag.create holders. The
 * tag of a published release cannot be deleted (the API refuses too).
 */
export function TagsView() {
  const { info, repo, refs, failure } = useRepo({ refs: true });
  const t = useMessages().code.tags;
  const [list, setList] = useState<TagList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    if (!repo) return;
    api<TagList>(`${repoApi(repo.fullName)}/tags`).then(setList, (err) => setError(releaseMessage(err)));
  }, [repo]);
  useEffect(load, [load]);

  if (!info) return null;
  if (failure) return <Alert>{failure}</Alert>;
  if (!repo || !refs) return null;
  const canWrite = Boolean(list?.canManage) && !repo.isArchived;

  async function run(action: () => Promise<void>, done: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      setNotice(done);
      load();
    } catch (err) {
      setError(releaseMessage(err));
    } finally {
      setBusy(false);
    }
  }

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    const name = String(form.get("name") ?? "").trim();
    const target = String(form.get("target") ?? "");
    const message = String(form.get("message") ?? "");
    if (!isValidRefName(name)) {
      setError(t.invalidName);
      return;
    }
    void run(async () => {
      await api<Tag>(`${repoApi(repo!.fullName)}/tags`, { method: "POST", body: { name, target, message } });
      formEl.reset();
    }, t.created(name));
  }

  function remove(tag: Tag) {
    if (!window.confirm(t.confirmDelete(tag.name))) return;
    const path = tag.name.split("/").map(encodeURIComponent).join("/");
    void run(() => api(`${repoApi(repo!.fullName)}/tags/${path}`, { method: "DELETE" }), t.deleted(tag.name));
  }

  return (
    <>
      <RepoHeader repo={repo} active="releases" />
      <ReleaseTabs fullName={repo.fullName} active="tags" />
      {error && <Alert>{error}</Alert>}
      {notice && <Alert kind="success">{notice}</Alert>}
      {canWrite && refs.branches.length > 0 && <CreateTagForm refs={refs} busy={busy} onSubmit={create} />}
      {list && list.tags.length === 0 && (
        <Box>
          <EmptyState icon={<TagIcon size={24} />} title={t.emptyTitle}>
            {fill(t.emptyBody, { command: <code className="font-mono">git push origin v1.0.0</code> })}
          </EmptyState>
        </Box>
      )}
      {list && list.tags.length > 0 && (
        <Box>
          <BoxHeader>
            <span className="font-semibold">{t.heading}</span>
            <span className="text-muted">{list.tags.length}</span>
          </BoxHeader>
          <ul className="divide-y divide-line-muted text-sm" aria-label={t.heading}>
            {list.tags.map((tag) => (
              <TagRow key={tag.name} fullName={repo.fullName} tag={tag} canWrite={canWrite} busy={busy} onDelete={() => remove(tag)} />
            ))}
          </ul>
        </Box>
      )}
      {list?.truncated && <p className="text-xs text-muted">{t.truncated(TAG_LIST_LIMIT)}</p>}
    </>
  );
}

/** Releases / Tags switch under the repository tabs. */
export function ReleaseTabs({ fullName, active }: { fullName: string; active: "releases" | "tags" }) {
  const t = useMessages().code.tags;
  return (
    <UnderlineNav
      label={t.tabs}
      active={active}
      items={[
        { key: "releases", href: releasesHref(fullName), label: t.releasesTab },
        { key: "tags", href: tagsHref(fullName), label: t.tagsTab, icon: <TagIcon /> },
      ]}
    />
  );
}

function TagRow({ fullName, tag, canWrite, busy, onDelete }: { fullName: string; tag: Tag; canWrite: boolean; busy: boolean; onDelete: () => void }) {
  const t = useMessages().code.tags;
  const locked = tag.release !== null && !tag.release.draft;
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 hover:bg-subtle/60" data-testid={`tag-${tag.name}`}>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-2">
          <TagIcon className="text-muted" />
          <Link href={treeHref(fullName, tag.name)} className="rounded bg-accent-subtle px-1.5 py-0.5 font-mono text-[13px] font-medium text-accent hover:underline">
            {tag.name}
          </Link>
          <Label>{tag.annotated ? t.annotated : t.lightweight}</Label>
          {tag.release && (
            <Link href={releaseHref(fullName, tag.name)} className="hover:underline">
              <Label tone={tag.release.draft ? "neutral" : "success"}>{tag.release.draft ? t.draftRelease : t.release}</Label>
            </Link>
          )}
        </span>
        {tag.subject && <span className="mt-1 block truncate text-fg">{tag.subject}</span>}
        <span className="mt-1 flex min-w-0 items-center gap-1.5 text-xs text-muted">
          {tag.tagger ? (
            <>
              <Avatar name={tag.tagger.name} size={16} />
              <span className="truncate">
                {fill(t.createdBy, { name: <span className="font-medium text-fg">{tag.tagger.name}</span>, time: <RelativeTime value={tag.tagger.date} /> })}
              </span>
            </>
          ) : (
            <RelativeTime value={tag.commit.authoredAt} />
          )}
          <span>·</span>
          <Link href={commitHref(fullName, tag.commit.oid)} className="font-mono hover:text-accent hover:underline">
            {shortOid(tag.commit.oid)}
          </Link>
          <span className="truncate">{tag.commit.subject}</span>
        </span>
      </span>
      <span className="flex items-center gap-1 text-xs">
        <a href={downloadHref(fullName, tag.name, "zip")} download className="flex items-center gap-1 rounded-md px-2 py-1 text-muted hover:bg-inset hover:text-fg">
          <DownloadIcon /> zip
        </a>
        <a href={downloadHref(fullName, tag.name, "tar.gz")} download className="flex items-center gap-1 rounded-md px-2 py-1 text-muted hover:bg-inset hover:text-fg">
          <DownloadIcon /> tar.gz
        </a>
        {canWrite && !tag.release && (
          <LinkButton href={newReleaseHref(fullName, tag.name)} size="sm" variant="invisible">
            {t.createRelease}
          </LinkButton>
        )}
        {canWrite && (
          <IconButton
            size="sm"
            label={locked ? t.locked(tag.name) : t.delete(tag.name)}
            icon={<TrashIcon />}
            className="hover:text-danger"
            disabled={busy || locked}
            onClick={onDelete}
          />
        )}
      </span>
    </li>
  );
}

function CreateTagForm({ refs, busy, onSubmit }: { refs: Refs; busy: boolean; onSubmit: (e: FormEvent<HTMLFormElement>) => void }) {
  const t = useMessages().code.tags;
  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-3 rounded-md border border-line bg-subtle p-4" aria-label={t.createForm}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <div className="sm:w-64">
          <Field label={t.newTag} name="name" required maxLength={255} placeholder="v1.0.0" className="font-mono" />
        </div>
        <SelectField label={t.target} name="target" defaultValue={refs.defaultBranch} className="w-auto font-mono">
          {refs.branches.map((b) => (
            <option key={b.name} value={b.name}>
              {b.name}
            </option>
          ))}
        </SelectField>
      </div>
      <TextArea label={t.message} name="message" maxLength={65_536} hint={t.messageHint} className="min-h-16" />
      <div>
        <Button type="submit" disabled={busy} leading={<TagIcon />}>
          {t.create}
        </Button>
      </div>
    </form>
  );
}
