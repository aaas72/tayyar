"use client";

import { BRANCH_LIST_LIMIT, isValidRefName, type Branch, type BranchList } from "@tayyar/shared";
import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { BranchIcon, CompareIcon, HistoryIcon, ShieldIcon, TrashIcon } from "@/components/icons";
import { Alert, Avatar, Box, BoxHeader, Button, EmptyState, Field, IconButton, Label, RelativeTime, inputClass } from "@/components/ui";
import { useMessages } from "@/i18n";
import { api, messageFor } from "@/lib/api";
import { commitHref, commitsHref, compareHref, repoApi, shortOid, treeHref } from "@/lib/repo";
import { fill } from "@/i18n/fill";
import { RepoHeader } from "../repo-header";
import { useRepo } from "../use-repo";

/**
 * Branches (Phase 5): list with the latest commit, create from a branch,
 * tag or commit, delete with the oid shown (the API refuses if it moved).
 * Buttons follow repository.push; the API decides again.
 */
export function BranchesView() {
  const { info, repo, failure } = useRepo();
  const m = useMessages();
  const t = m.code.branches;
  const [list, setList] = useState<BranchList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    if (!repo) return;
    api<BranchList>(`${repoApi(repo.fullName)}/branches`).then(setList, (err) => setError(messageFor(err)));
  }, [repo]);
  useEffect(load, [load]);

  if (!info) return null;
  if (failure) return <Alert>{failure}</Alert>;
  if (!repo) return null;
  const canWrite = repo.access.permissions.includes("repository.push") && !repo.isArchived;

  async function run(action: () => Promise<void>, done: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      setNotice(done);
      load();
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    const name = String(form.get("name") ?? "").trim();
    const from = String(form.get("from") ?? "").trim();
    if (!isValidRefName(name)) {
      setError(t.invalidName);
      return;
    }
    void run(async () => {
      await api<Branch>(`${repoApi(repo!.fullName)}/branches`, { method: "POST", body: { name, from } });
      formEl.reset();
    }, t.created(name));
  }

  function remove(branch: Branch) {
    if (!window.confirm(t.confirmDelete(branch.name))) return;
    const path = branch.name.split("/").map(encodeURIComponent).join("/");
    void run(
      () => api(`${repoApi(repo!.fullName)}/branches/${path}?${new URLSearchParams({ expectedOid: branch.commit.oid })}`, { method: "DELETE" }),
      t.deleted(branch.name),
    );
  }

  return (
    <>
      <RepoHeader repo={repo} active="branches" />
      {error && <Alert>{error}</Alert>}
      {notice && <Alert kind="success">{notice}</Alert>}
      {canWrite && list && list.branches.length > 0 && (
        <form onSubmit={create} className="flex flex-col gap-3 rounded-md border border-line bg-subtle p-4 sm:flex-row sm:items-end" aria-label={t.create}>
          <div className="sm:w-72">
            <Field label={t.newBranch} name="name" required maxLength={255} placeholder={t.placeholder} />
          </div>
          <label className="flex flex-col gap-1.5 text-sm">
            <span className="font-semibold">{t.source}</span>
            <select name="from" defaultValue={list.defaultBranch} className={`${inputClass} w-auto font-mono`}>
              {list.branches.map((b) => (
                <option key={b.name} value={b.name}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
          <Button type="submit" disabled={busy} leading={<BranchIcon />}>
            {t.create}
          </Button>
        </form>
      )}
      {list && list.branches.length === 0 && (
        <Box>
          <EmptyState icon={<BranchIcon size={24} />} title={t.emptyTitle}>
            {t.emptyBody}
          </EmptyState>
        </Box>
      )}
      {list && list.branches.length > 0 && (
        <Box>
          <BoxHeader>
            <span className="font-semibold">{t.heading}</span>
            <span className="text-muted">{list.branches.length}</span>
          </BoxHeader>
          <ul className="divide-y divide-line-muted text-sm" aria-label={t.heading}>
            {list.branches.map((b) => (
              <li key={b.name} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 hover:bg-subtle/60" data-testid={`branch-${b.name}`}>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <BranchIcon className="text-muted" />
                    <Link href={treeHref(repo.fullName, b.name)} className="rounded bg-accent-subtle px-1.5 py-0.5 font-mono text-[13px] font-medium text-accent hover:underline">
                      {b.name}
                    </Link>
                    {b.isDefault && <Label tone="accent">{t.default}</Label>}
                    {b.protected && (
                      <Label tone="attention" icon={<ShieldIcon size={12} />}>
                        {t.protected}
                      </Label>
                    )}
                  </span>
                  <span className="mt-1 flex min-w-0 items-center gap-1.5 text-xs text-muted">
                    <Avatar name={b.commit.authorName} size={16} />
                    <span className="truncate">
                      {fill(t.updated, { name: <span className="font-medium text-fg">{b.commit.authorName}</span>, time: <RelativeTime value={b.commit.authoredAt} /> })} ·{" "}
                      <Link href={commitHref(repo.fullName, b.commit.oid)} className="font-mono hover:text-accent hover:underline">
                        {shortOid(b.commit.oid)}
                      </Link>{" "}
                      {b.commit.subject}
                    </span>
                  </span>
                </span>
                <span className="flex items-center gap-1 text-xs">
                  <Link href={commitsHref(repo.fullName, b.name)} className="flex items-center gap-1 rounded-md px-2 py-1 text-muted hover:bg-inset hover:text-fg">
                    <HistoryIcon /> {m.code.repo.history}
                  </Link>
                  {!b.isDefault && (
                    <Link href={compareHref(repo.fullName, list.defaultBranch, b.name)} className="flex items-center gap-1 rounded-md px-2 py-1 text-muted hover:bg-inset hover:text-fg">
                      <CompareIcon /> {m.code.repo.compare}
                    </Link>
                  )}
                  {canWrite && !b.isDefault && (
                    <IconButton
                      size="sm"
                      label={t.delete(b.name)}
                      icon={<TrashIcon />}
                      className="hover:text-danger"
                      disabled={busy}
                      onClick={() => remove(b)}
                    />
                  )}
                </span>
              </li>
            ))}
          </ul>
        </Box>
      )}
      {list?.truncated && <p className="text-xs text-muted">{t.truncated(BRANCH_LIST_LIMIT)}</p>}
    </>
  );
}
