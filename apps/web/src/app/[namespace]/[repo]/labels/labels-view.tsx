"use client";

import { LABEL_DESCRIPTION_MAX, LABEL_NAME_MAX, suggestedLabels, type Label as LabelDto, type LabelList } from "@tayyar/shared";
import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { PencilIcon, TagIcon, TrashIcon } from "@/components/icons";
import { IssueLabel } from "@/components/issue-label";
import { Alert, Box, BoxHeader, BoxList, Button, EmptyState, IconButton, inputClass } from "@/components/ui";
import { api } from "@/lib/api";
import { issueMessage, issuesHref, labelsApi } from "@/lib/issue";
import { RepoHeader } from "../repo-header";
import { useRepo } from "../use-repo";
import { useLocale, useMessages } from "@/i18n";

const PALETTE = ["#d73a4a", "#e99695", "#fbca04", "#0e8a16", "#a2eeef", "#0075ca", "#1d76db", "#5319e7", "#d876e3", "#b60205", "#5b6b82", "#18c2b8"];
const randomColor = () => PALETTE[Math.floor(Math.random() * PALETTE.length)]!;

/**
 * `/<ns>/<repo>/labels` (ADR-058 §4): everyone who reads the repository sees
 * the labels and their open issues; repository.settings (MAINTAINER) adds,
 * edits and deletes them, or adds the suggested set.
 */
export function LabelsView() {
  const { info, repo, failure } = useRepo();
  const [list, setList] = useState<LabelList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const fullName = repo?.fullName;
  const m = useMessages();
  const t = m.review.labels;
  const { locale } = useLocale();

  const load = useCallback(() => {
    if (!fullName) return Promise.resolve();
    return api<LabelList>(labelsApi(fullName)).then(
      (l) => {
        setList(l);
        setError(null);
      },
      (err) => setError(issueMessage(err)),
    );
  }, [fullName]);
  useEffect(() => {
    void load();
  }, [load]);

  if (!info) return null;
  if (failure) return <Alert>{failure}</Alert>;
  if (!repo) return null;
  const canManage = Boolean(list?.canManage) && !repo.isArchived;
  const missing = suggestedLabels(locale).filter((s) => !list?.items.some((l) => l.name.toLowerCase() === s.name.toLowerCase()));

  async function addSuggested() {
    try {
      setList(await api<LabelList>(`${labelsApi(repo!.fullName)}/suggested`, { method: "POST" }));
      setError(null);
    } catch (err) {
      setError(issueMessage(err));
    }
  }

  return (
    <>
      <RepoHeader repo={repo} active="issues" />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-xl font-semibold">{m.review.common.labels}</h3>
        {canManage && (
          <div className="flex flex-wrap gap-2">
            {missing.length > 0 && (
              <Button size="sm" variant="secondary" onClick={addSuggested}>
                {t.addSuggested}
              </Button>
            )}
            {!creating && (
              <Button size="sm" onClick={() => setCreating(true)}>
                {t.newLabel}
              </Button>
            )}
          </div>
        )}
      </div>
      {error && <Alert>{error}</Alert>}
      {creating && (
        <Box>
          <LabelForm
            fullName={repo.fullName}
            onDone={async () => {
              setCreating(false);
              await load();
            }}
          />
        </Box>
      )}
      {list && (
        <Box>
          <BoxHeader>{t.count(list.items.length)}</BoxHeader>
          {list.items.length === 0 ? (
            <EmptyState icon={<TagIcon size={24} />} title={m.review.common.noLabelsInRepo}>
              {canManage ? (
                <>{t.emptyManage}</>
              ) : (
                <>{t.emptyReadOnly}</>
              )}
            </EmptyState>
          ) : (
            <BoxList aria-label={m.review.common.labels}>
              {list.items.map((l) => (
                <LabelRow key={l.id} fullName={repo.fullName} label={l} canManage={canManage} onChanged={load} />
              ))}
            </BoxList>
          )}
        </Box>
      )}
    </>
  );
}

function LabelRow({ fullName, label, canManage, onChanged }: { fullName: string; label: LabelDto; canManage: boolean; onChanged: () => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const m = useMessages();
  const t = m.review.labels;

  if (editing) {
    return (
      <li>
        <LabelForm
          fullName={fullName}
          label={label}
          onDone={async () => {
            setEditing(false);
            await onChanged();
          }}
        />
      </li>
    );
  }

  async function remove() {
    try {
      await api(`${labelsApi(fullName)}/${label.id}`, { method: "DELETE" });
      await onChanged();
    } catch (err) {
      setError(issueMessage(err));
    }
  }

  return (
    <li className="flex flex-col gap-2 px-4 py-3 text-sm" data-testid={`label-row-${label.name}`}>
      <div className="flex flex-wrap items-center gap-3">
        <span className="w-48 shrink-0">
          <IssueLabel label={label} size="md" />
        </span>
        <span className="min-w-0 flex-1 text-muted">{label.description}</span>
        <Link href={issuesHref(fullName, { labels: label.name })} className="text-xs text-muted hover:text-accent">
          {t.openIssues(label.openIssues)}
        </Link>
        {canManage && (
          <span className="flex gap-1">
            <IconButton size="sm" label={t.editLabel(label.name)} icon={<PencilIcon />} onClick={() => setEditing(true)} />
            <IconButton size="sm" label={t.deleteLabel(label.name)} icon={<TrashIcon />} onClick={() => setConfirming(true)} />
          </span>
        )}
      </div>
      {confirming && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-danger/40 bg-danger-subtle px-3 py-2">
          <span className="flex-1">
            {t.confirmDelete(label.name, label.openIssues)}
          </span>
          <Button size="sm" variant="danger" onClick={remove}>
            {m.review.common.delete}
          </Button>
          <Button size="sm" variant="invisible" onClick={() => setConfirming(false)}>
            {m.review.common.cancel}
          </Button>
        </div>
      )}
      {error && <Alert>{error}</Alert>}
    </li>
  );
}

function LabelForm({ fullName, label, onDone }: { fullName: string; label?: LabelDto; onDone: () => Promise<void> }) {
  const [name, setName] = useState(label?.name ?? "");
  const [color, setColor] = useState(label?.color ?? randomColor);
  const [description, setDescription] = useState(label?.description ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const valid = /^#[0-9a-fA-F]{6}$/.test(color) && name.trim().length > 0;
  const m = useMessages();
  const t = m.review.labels;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!valid) return;
    setBusy(true);
    try {
      const body = { name: name.trim(), color: color.toLowerCase(), description: description.trim() };
      await api(label ? `${labelsApi(fullName)}/${label.id}` : labelsApi(fullName), { method: label ? "PATCH" : "POST", body });
      await onDone();
    } catch (err) {
      setError(issueMessage(err));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} aria-label={label ? t.editForm : t.newLabel} className="flex flex-col gap-3 px-4 py-3 text-sm">
      <div>
        <IssueLabel label={{ name: name.trim() || t.preview, color: /^#[0-9a-fA-F]{6}$/.test(color) ? color.toLowerCase() : "#8a98ad", description }} size="md" />
      </div>
      <div className="grid gap-3 sm:grid-cols-[1fr_10rem_2fr]">
        <label className="flex flex-col gap-1">
          <span className="font-semibold">{t.name}</span>
          <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={LABEL_NAME_MAX} className={inputClass} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-semibold">{t.color}</span>
          <span className="flex gap-2">
            <input type="color" value={/^#[0-9a-fA-F]{6}$/.test(color) ? color.toLowerCase() : "#8a98ad"} onChange={(e) => setColor(e.target.value)} aria-label={t.pickColor} className="h-9 w-10 shrink-0 cursor-pointer rounded-md border border-line bg-canvas" />
            <input value={color} onChange={(e) => setColor(e.target.value)} required pattern="#[0-9a-fA-F]{6}" aria-label={t.colorCode} className={`${inputClass} font-mono`} />
          </span>
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-semibold">{m.review.common.description}</span>
          <input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={LABEL_DESCRIPTION_MAX} placeholder={t.optional} className={inputClass} />
        </label>
      </div>
      {error && <Alert>{error}</Alert>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="invisible" onClick={() => void onDone()}>
          {m.review.common.cancel}
        </Button>
        <Button type="submit" disabled={busy || !valid}>
          {label ? m.review.common.save : t.create}
        </Button>
      </div>
    </form>
  );
}
