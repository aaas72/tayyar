"use client";

import { ISSUE_BODY_MAX, ISSUE_TITLE_MAX, type IssueDetail, type LabelList } from "@tayyar/shared";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { IssueLabel } from "@/components/issue-label";
import { Alert, Box, Button, Checkbox, Field, inputClass, LinkButton } from "@/components/ui";
import { api } from "@/lib/api";
import { issueHref, issueMessage, issuesApi, issuesHref, labelsApi } from "@/lib/issue";
import { RepoHeader } from "../../repo-header";
import { useRepo } from "../../use-repo";
import { MentionTextarea } from "@/components/mention-textarea";
import { useMessages } from "@/i18n";
import { fill } from "@/i18n/fill";

/** `/<ns>/<repo>/issues/new`: title, Markdown description and, with issue.triage, labels and "assign to me". */
export function NewIssueView() {
  const { info, repo, failure } = useRepo();
  const router = useRouter();
  const [labels, setLabels] = useState<LabelList | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fullName = repo?.fullName;
  const canTriage = Boolean(repo?.access.permissions.includes("issue.triage"));
  const m = useMessages();
  const t = m.review.newIssue;

  useEffect(() => {
    if (fullName && canTriage) api<LabelList>(labelsApi(fullName)).then(setLabels, () => setLabels(null));
  }, [fullName, canTriage]);

  if (!info) return null;
  if (failure) return <Alert>{failure}</Alert>;
  if (!repo) return null;
  if (!repo.access.permissions.includes("issue.create") || repo.isArchived) {
    return (
      <>
        <RepoHeader repo={repo} active="issues" />
        <Alert>{repo.isArchived ? t.archived : t.noPermission}</Alert>
      </>
    );
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const body = {
      title: String(form.get("title") ?? "").trim(),
      body: String(form.get("body") ?? ""),
      labels: form.getAll("label").map(String),
      assignees: form.get("assign-me") ? [info!.user.username] : [],
    };
    if (!body.title) return;
    setBusy(true);
    try {
      const created = await api<IssueDetail>(issuesApi(repo!.fullName), { method: "POST", body });
      router.push(issueHref(repo!.fullName, created.number));
    } catch (err) {
      setError(issueMessage(err));
      setBusy(false);
    }
  }

  return (
    <>
      <RepoHeader repo={repo} active="issues" />
      <h3 className="text-xl font-semibold">{t.heading}</h3>
      <form onSubmit={submit} aria-label={t.heading} className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_16rem]">
        <Box className="flex flex-col gap-4 p-4">
          <Field label={m.review.common.title} name="title" required maxLength={ISSUE_TITLE_MAX} autoFocus placeholder={t.titlePlaceholder} />
          <div className="flex flex-col gap-1.5 text-sm">
            <label htmlFor="new-issue-body" className="font-semibold text-fg">
              {m.review.common.description}
            </label>
            <MentionTextarea
              repo={repo.fullName}
              id="new-issue-body"
              name="body"
              rows={12}
              maxLength={ISSUE_BODY_MAX}
              aria-describedby="new-issue-body-hint"
              className={`${inputClass} min-h-24 font-mono`}
            />
            <span id="new-issue-body-hint" className="text-xs text-muted">
              {fill(t.bodyHint, { ref: <code>#12</code>, mention: <code>{t.mentionExample}</code> })}
            </span>
          </div>
          {error && <Alert>{error}</Alert>}
          <div className="flex justify-end gap-2">
            <LinkButton href={issuesHref(repo.fullName)} variant="invisible">
              {m.review.common.cancel}
            </LinkButton>
            <Button type="submit" disabled={busy}>
              {t.submit}
            </Button>
          </div>
        </Box>
        {canTriage && (
          <aside className="flex flex-col gap-4 text-sm" aria-label={m.review.issue.details}>
            <fieldset className="flex flex-col gap-2 border-b border-line pb-4">
              <legend className="mb-2 text-xs font-semibold text-muted">{m.review.common.assignees}</legend>
              <Checkbox name="assign-me" label={t.assignMe} />
            </fieldset>
            <fieldset className="flex flex-col gap-1.5 border-b border-line pb-4">
              <legend className="mb-2 text-xs font-semibold text-muted">{m.review.common.labels}</legend>
              {labels && labels.items.length === 0 && <p className="text-xs text-muted">{m.review.common.noLabelsInRepo}</p>}
              {labels?.items.map((l) => (
                <Checkbox key={l.id} name="label" value={l.name} label={<IssueLabel label={l} />} />
              ))}
            </fieldset>
          </aside>
        )}
      </form>
    </>
  );
}
