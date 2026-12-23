"use client";

import type { PullComment, PullEvent, PullRequestDetail, PullRequirements, PullReview, PullReviewer, PullThread, PullTimeline, Repository } from "@tayyar/shared";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import {
  AlertIcon,
  BranchIcon,
  CheckCircleIcon,
  CheckIcon,
  CommentIcon,
  CommitIcon,
  DotIcon,
  EyeIcon,
  MergeIcon,
  PencilIcon,
  PeopleIcon,
  PullRequestClosedIcon,
  PullRequestDraftIcon,
  PullRequestIcon,
  TrashIcon,
  XIcon,
} from "@/components/icons";
import { Markdown } from "@/components/markdown";
import { Alert, Avatar, Box, Button, IconButton, Label, RelativeTime, inputClass } from "@/components/ui";
import { UserPicker } from "@/components/user-picker";
import { api } from "@/lib/api";
import { REVIEW_STATE_TEXT, branchApi, eventText, pullApi, pullMessage } from "@/lib/pull";
import { roleLabel } from "@/lib/roles";
import { repoApi } from "@/lib/repo";
import { ChecksBox } from "../ci/checks";
import { PagesPreviewBox } from "./pages-preview";
import { ReviewThread } from "./review-thread";
import { SuggestionProvider } from "./suggestions";
import { MentionTextarea } from "@/components/mention-textarea";
import { useMessages } from "@/i18n";

type Run = (action: () => Promise<unknown>) => Promise<boolean>;

/** Runs one action at a time and turns its failure into a message. */
function useAction(): { busy: boolean; error: string | null; run: Run; setError: (e: string | null) => void } {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback<Run>(async (action) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      return true;
    } catch (err) {
      setError(pullMessage(err));
      return false;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, run, setError };
}

/** Sohbet tab: description, timeline, merge box, comment form; reviewers on the side. */
export function Conversation({ repo, pr, reload }: { repo: Repository; pr: PullRequestDetail; reload: () => Promise<void> }) {
  const [timeline, setTimeline] = useState<PullTimeline | null>(null);
  const [error, setError] = useState<string | null>(null);
  const base = pullApi(repo.fullName, pr.number);
  const m = useMessages();

  const loadTimeline = useCallback(
    () =>
      api<PullTimeline>(`${base}/timeline`).then(
        (t) => {
          setTimeline(t);
          setError(null);
        },
        (err) => setError(pullMessage(err)),
      ),
    [base],
  );
  useEffect(() => {
    void loadTimeline();
  }, [loadTimeline]);
  const refresh = useCallback(() => Promise.all([reload(), loadTimeline()]).then(() => undefined), [reload, loadTimeline]);

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_16rem]">
      <div className="flex min-w-0 flex-col gap-4">
        <SuggestionProvider fullName={repo.fullName} base={base} headOid={pr.headOid} open={pr.state === "open"} onApplied={refresh}>
          <Description fullName={repo.fullName} pr={pr} onSaved={refresh} />
          {error && <Alert>{error}</Alert>}
          {timeline?.truncated && <p className="text-xs text-muted">{m.review.common.olderEvents}</p>}
          {timeline && (
            <ol aria-label={m.review.common.timeline} className="flex flex-col gap-3">
              {timeline.items.map((item) =>
                item.kind === "comment" ? (
                  <li key={item.id}>
                    <CommentCard fullName={repo.fullName} base={base} comment={item} onChanged={loadTimeline} />
                  </li>
                ) : item.kind === "event" ? (
                  <li key={item.id}>
                    <EventRow event={item} />
                  </li>
                ) : (
                  <li key={item.id}>
                    <ReviewCard fullName={repo.fullName} base={base} review={item} threads={item.threads} onChanged={refresh} />
                  </li>
                ),
              )}
            </ol>
          )}
          {pr.state === "open" && <PagesPreviewBox fullName={repo.fullName} number={pr.number} headSha={pr.headOid} />}
          {pr.state === "open" && <ChecksBox fullName={repo.fullName} sha={pr.headOid} onChange={() => void refresh()} />}
          <StatusBox repo={repo} pr={pr} refresh={refresh} />
          {pr.viewer.canComment && <CommentForm fullName={repo.fullName} base={base} pr={pr} refresh={refresh} />}
        </SuggestionProvider>
      </div>
      <aside className="flex flex-col gap-4 text-sm" aria-label={m.review.conversation.details}>
        <Reviewers base={base} pr={pr} refresh={refresh} />
      </aside>
    </div>
  );
}

// --- description ---------------------------------------------------------------

function Description({ fullName, pr, onSaved }: { fullName: string; pr: PullRequestDetail; onSaved: () => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const { busy, error, run } = useAction();
  const m = useMessages();

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = String(new FormData(event.currentTarget).get("body") ?? "");
    if (await run(() => api(pullApi(fullName, pr.number), { method: "PATCH", body: { body } }))) {
      setEditing(false);
      await onSaved();
    }
  }

  return (
    <Box>
      <header className="flex items-center gap-2 border-b border-line bg-subtle px-4 py-2 text-sm">
        <Avatar name={pr.author.username} size={24} />
        <strong>{pr.author.username}</strong>
        <span className="text-muted">
          {m.review.common.opened} <RelativeTime value={pr.createdAt} />
        </span>
        <span className="flex-1" />
        {pr.viewer.canEdit && !editing && <IconButton size="sm" label={m.review.common.editDescription} icon={<PencilIcon />} onClick={() => setEditing(true)} />}
      </header>
      <div className="px-4 py-3">
        {editing ? (
          <form onSubmit={save} className="flex flex-col gap-2" aria-label={m.review.common.editDescription}>
            <MentionTextarea repo={fullName} name="body" defaultValue={pr.body} rows={8} maxLength={65536} aria-label={m.review.common.description} className={`${inputClass} font-mono`} />
            {error && <Alert>{error}</Alert>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="invisible" onClick={() => setEditing(false)}>
                {m.review.common.cancel}
              </Button>
              <Button type="submit" disabled={busy}>
                {m.review.common.save}
              </Button>
            </div>
          </form>
        ) : pr.body.trim() ? (
          <div data-testid="pull-body">
            <Markdown refs={fullName} mentions={pr.mentions}>{pr.body}</Markdown>
          </div>
        ) : (
          <p className="text-sm text-muted italic">{m.review.common.noDescription}</p>
        )}
      </div>
    </Box>
  );
}

// --- timeline ------------------------------------------------------------------

const EVENT_ICONS: Partial<Record<PullEvent["type"], ReactNode>> = {
  opened: <PullRequestIcon />,
  pushed: <CommitIcon />,
  review_requested: <EyeIcon />,
  review_request_removed: <EyeIcon />,
  closed: <PullRequestClosedIcon className="text-danger" />,
  reopened: <PullRequestIcon className="text-success" />,
  merged: <MergeIcon className="text-done" />,
  branch_deleted: <BranchIcon />,
  branch_restored: <BranchIcon />,
  converted_to_draft: <PullRequestDraftIcon />,
  ready_for_review: <EyeIcon />,
  title_changed: <PencilIcon />,
  review_dismissed: <XIcon />,
};

function EventRow({ event }: { event: PullEvent }) {
  return (
    <div className="flex items-center gap-2 px-2 text-sm text-muted" data-testid={`event-${event.type}`}>
      <span className="flex size-7 shrink-0 items-center justify-center rounded-full border border-line bg-subtle">{EVENT_ICONS[event.type] ?? <DotIcon />}</span>
      <span className="min-w-0 break-words">
        <strong className="text-fg">{event.actor?.username ?? "Tayyar"}</strong> {eventText(event)} <RelativeTime value={event.createdAt} />
      </span>
    </div>
  );
}

function CommentCard({ fullName, base, comment, onChanged }: { fullName: string; base: string; comment: PullComment; onChanged: () => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const { busy, error, run } = useAction();
  const url = `${base}/comments/${comment.id}`;
  const m = useMessages();

  if (comment.deleted) {
    return (
      <div className="rounded-md border border-dashed border-line px-4 py-2 text-sm text-muted italic" data-testid="comment-deleted">
        {m.review.common.commentDeleted}
      </div>
    );
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = String(new FormData(event.currentTarget).get("body") ?? "");
    if (await run(() => api(url, { method: "PATCH", body: { body } }))) {
      setEditing(false);
      await onChanged();
    }
  }

  async function remove() {
    if (await run(() => api(url, { method: "DELETE" }))) await onChanged();
  }

  return (
    <Box data-testid="comment">
      <header className="flex flex-wrap items-center gap-2 border-b border-line bg-subtle px-4 py-2 text-sm">
        <Avatar name={comment.author.username} size={24} />
        <strong>{comment.author.username}</strong>
        <span className="text-muted">
          {m.review.common.commented} <RelativeTime value={comment.createdAt} />
          {comment.editedAt && m.review.common.edited}
        </span>
        <span className="flex-1" />
        {comment.viewer.canEdit && !editing && <IconButton size="sm" label={m.review.common.editComment} icon={<PencilIcon />} onClick={() => setEditing(true)} />}
        {comment.viewer.canDelete && !confirming && <IconButton size="sm" label={m.review.common.deleteComment} icon={<TrashIcon />} onClick={() => setConfirming(true)} />}
      </header>
      <div className="px-4 py-3">
        {editing ? (
          <form onSubmit={save} className="flex flex-col gap-2" aria-label={m.review.common.editComment}>
            <MentionTextarea repo={fullName} name="body" defaultValue={comment.body} rows={5} required maxLength={65536} aria-label={m.review.common.comment} className={`${inputClass} font-mono`} />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="invisible" onClick={() => setEditing(false)}>
                {m.review.common.cancel}
              </Button>
              <Button type="submit" disabled={busy}>
                {m.review.common.save}
              </Button>
            </div>
          </form>
        ) : (
          <Markdown refs={fullName} mentions={comment.mentions}>{comment.body}</Markdown>
        )}
        {confirming && (
          <div className="mt-3 flex flex-wrap items-center gap-2 rounded-md border border-danger/40 bg-danger-subtle px-3 py-2 text-sm">
            <span className="flex-1">{m.review.common.confirmDeleteComment}</span>
            <Button size="sm" variant="danger" disabled={busy} onClick={remove}>
              {m.review.common.delete}
            </Button>
            <Button size="sm" variant="invisible" onClick={() => setConfirming(false)}>
              {m.review.common.cancel}
            </Button>
          </div>
        )}
        {error && <Alert>{error}</Alert>}
      </div>
    </Box>
  );
}

const REVIEW_ICON: Record<PullReview["state"], ReactNode> = {
  approved: <CheckIcon className="text-success" />,
  changes_requested: <AlertIcon className="text-danger" />,
  commented: <EyeIcon />,
  dismissed: <XIcon className="text-muted" />,
};

/** A submitted review with its summary, dismissal and the threads it started (ADR-043 §6, §10). */
function ReviewCard({ fullName, base, review, threads, onChanged }: { fullName: string; base: string; review: PullReview; threads: PullThread[]; onChanged: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  const m = useMessages();

  async function dismiss() {
    const message = window.prompt(m.review.conversation.dismissPrompt);
    if (!message?.trim()) return;
    if (await run(() => api(`${base}/reviews/${review.id}/dismiss`, { method: "POST", body: { message } }))) await onChanged();
  }

  return (
    <div className="flex flex-col gap-2" data-testid={`review-${review.state}`}>
      <div className="flex flex-wrap items-center gap-2 px-2 text-sm text-muted">
        <span className="flex size-7 shrink-0 items-center justify-center rounded-full border border-line bg-subtle">{REVIEW_ICON[review.state]}</span>
        <span className="min-w-0 flex-1 break-words">
          <strong className="text-fg">{review.reviewer.username}</strong> {REVIEW_STATE_TEXT[review.state]} <RelativeTime value={review.submittedAt} />
        </span>
        {review.viewer.canDismiss && (
          <Button size="sm" variant="invisible" disabled={busy} onClick={dismiss}>
            {m.review.conversation.dismiss}
          </Button>
        )}
      </div>
      {review.dismissal && (
        <p className="ml-9 text-xs text-muted">
          {review.dismissal.by ? (
            <>
              <strong className="text-fg">{review.dismissal.by.username}</strong> {m.review.conversation.dismissedBy} {review.dismissal.reason}
            </>
          ) : (
            m.review.conversation.dismissedByPush
          )}
        </p>
      )}
      {(review.body.trim() || threads.length > 0) && (
        <div className="ml-9 flex flex-col gap-2">
          {review.body.trim() && (
            <Box className={review.state === "changes_requested" ? "border-danger/40" : review.state === "approved" ? "border-success/50" : ""}>
              <div className="px-4 py-3 text-sm">
                <Markdown refs={fullName} mentions={review.mentions}>{review.body}</Markdown>
              </div>
            </Box>
          )}
          {threads.map((t) => (
            <ReviewThread key={t.id} fullName={fullName} base={base} thread={t} context onChanged={onChanged} />
          ))}
        </div>
      )}
      {error && <Alert>{error}</Alert>}
    </div>
  );
}

// --- status / merge ------------------------------------------------------------

function StatusBox({ repo, pr, refresh }: { repo: Repository; pr: PullRequestDetail; refresh: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  const m = useMessages();
  const canPush = repo.access.permissions.includes("repository.push") && !repo.isArchived;

  // Deleting with the pull request's head as the expected value: a branch that moved on stays.
  async function deleteBranch() {
    if (await run(() => api(`${branchApi(repo.fullName, pr.source)}?${new URLSearchParams({ expectedOid: pr.headOid })}`, { method: "DELETE" }))) await refresh();
  }

  async function restoreBranch() {
    if (await run(() => api(`${repoApi(repo.fullName)}/branches`, { method: "POST", body: { name: pr.source, from: pr.headOid } }))) await refresh();
  }

  if (pr.state === "merged") {
    return (
      <Box className="border-done/50" data-testid="merge-status">
        <div className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
          <MergeIcon className="text-done" size={20} />
          <span className="flex-1">
            <strong>{m.review.conversation.merged}</strong>{" "}
            {pr.sourceExists ? (
              <>
                <span className="font-mono">{pr.source}</span> {m.review.conversation.branchDeletable}
              </>
            ) : (
              <>
                <span className="font-mono">{pr.source}</span> {m.review.conversation.branchDeleted}
              </>
            )}
          </span>
          {canPush &&
            (pr.sourceExists ? (
              <Button size="sm" variant="secondary" disabled={busy} onClick={deleteBranch}>
                {m.review.conversation.deleteBranch}
              </Button>
            ) : (
              <Button size="sm" variant="secondary" disabled={busy} onClick={restoreBranch}>
                {m.review.conversation.restoreBranch}
              </Button>
            ))}
        </div>
        {error && (
          <div className="px-4 pb-3">
            <Alert>{error}</Alert>
          </div>
        )}
      </Box>
    );
  }

  if (pr.state === "closed") {
    return (
      <Box data-testid="merge-status">
        <div className="flex items-center gap-3 px-4 py-3 text-sm">
          <PullRequestClosedIcon className="text-danger" size={20} />
          <strong className="flex-1">{m.review.conversation.closed}</strong>
        </div>
      </Box>
    );
  }

  return <MergeBox repo={repo} pr={pr} refresh={refresh} />;
}

function MergeBox({ repo, pr, refresh }: { repo: Repository; pr: PullRequestDetail; refresh: () => Promise<void> }) {
  const { busy, error, run, setError } = useAction();
  const m = useMessages();
  const mb = pr.mergeability;
  const status = mb?.status ?? "blocked";

  async function merge(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const message = String(form.get("message") ?? "").trim();
    await run(() =>
      api(`${pullApi(repo.fullName, pr.number)}/merge`, {
        method: "POST",
        body: { method: form.get("method") === "squash" ? "squash" : "merge", expectedHeadOid: pr.headOid, ...(message ? { message } : {}) },
      }),
    );
    // Success shows the merged state; a conflict or a moved branch shows what changed (the message stays).
    await refresh();
  }

  async function ready() {
    if (await run(() => api(pullApi(repo.fullName, pr.number), { method: "PATCH", body: { draft: false } }))) await refresh();
  }

  const shown = mb?.status === "conflict" ? mb.conflicts : [];

  return (
    <Box data-testid="merge-box" className={status === "mergeable" ? "border-success/50" : status === "conflict" ? "border-danger/40" : ""}>
      <div className="flex items-start gap-3 px-4 py-3 text-sm">
        {status === "mergeable" ? <CheckCircleIcon className="mt-0.5 text-success" size={20} /> : <AlertIcon className={`mt-0.5 ${status === "conflict" ? "text-danger" : "text-attention"}`} size={20} />}
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          {status === "mergeable" && <strong>{m.review.conversation.mergeable}</strong>}
          {status === "conflict" && (
            <>
              <strong>{m.review.conversation.conflict}</strong>
              <span className="text-muted">{m.review.conversation.conflictHint}</span>
            </>
          )}
          {status === "blocked" && mb?.reason && <strong>{m.review.conversation.blocked[mb.reason]}</strong>}
          {mb && <Requirements r={mb.requirements} />}
          {shown.length > 0 && (
            <ul aria-label={m.review.conversation.conflictFiles} className="mt-1 flex flex-col gap-0.5 font-mono text-xs">
              {shown.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          )}
        </div>
      </div>
      {pr.isDraft && pr.viewer.canEdit && (
        <div className="border-t border-line px-4 py-3">
          <Button variant="secondary" size="sm" disabled={busy} onClick={ready}>
            {m.review.conversation.markReady}
          </Button>
        </div>
      )}
      {pr.viewer.canMerge && status === "mergeable" && (
        <form onSubmit={merge} aria-label={m.review.conversation.merge} className="flex flex-col gap-3 border-t border-line px-4 py-3 text-sm">
          <fieldset className="flex flex-wrap gap-4">
            <legend className="sr-only">{m.review.conversation.mergeMethod}</legend>
            <label className="flex items-center gap-2">
              <input type="radio" name="method" value="merge" defaultChecked /> {m.review.conversation.mergeCommit}
            </label>
            <label className="flex items-center gap-2">
              <input type="radio" name="method" value="squash" /> {m.review.conversation.squash}
            </label>
          </fieldset>
          <details>
            <summary className="cursor-pointer text-muted hover:text-fg">{m.review.conversation.editMessage}</summary>
            <textarea
              name="message"
              rows={5}
              maxLength={65536}
              aria-label={m.review.common.commitMessage}
              placeholder={m.review.conversation.messagePlaceholder}
              className={`${inputClass} mt-2 font-mono`}
              onChange={() => setError(null)}
            />
          </details>
          <div>
            <Button type="submit" disabled={busy} leading={<MergeIcon />}>
              {m.review.conversation.submitMerge}
            </Button>
          </div>
        </form>
      )}
      {!pr.viewer.canMerge && status === "mergeable" && (
        <p className="border-t border-line px-4 py-3 text-sm text-muted">
          {mb?.requirements.mergeMinRole && mb.requirements.mergeMinRole !== "DEVELOPER"
            ? m.review.conversation.mergeMinRole(roleLabel(mb.requirements.mergeMinRole))
            : m.review.conversation.noMergePermission}
        </p>
      )}
      {error && (
        <div className="px-4 pb-3">
          <Alert>{error}</Alert>
        </div>
      )}
    </Box>
  );
}

/** What branch protection, required reviewers, required checks and code owners still want (ADR-043 §9, ADR-060 §10, ADR-073 §6). */
function Requirements({ r }: { r: PullRequirements }) {
  const m = useMessages();
  const t = m.review.conversation;
  if (r.patterns.length === 0 && r.pendingRequired.length === 0 && r.approvals.length === 0 && r.changesRequestedBy.length === 0 && !r.codeOwners) return null;
  const item = (ok: boolean, text: ReactNode, key: string) => (
    <li key={key} className="flex items-start gap-1.5">
      {ok ? <CheckIcon className="mt-0.5 shrink-0 text-success" /> : <XIcon className="mt-0.5 shrink-0 text-danger" />}
      <span>{text}</span>
    </li>
  );
  return (
    <ul aria-label={t.requirements} className="mt-1 flex flex-col gap-1 text-sm">
      {r.requiredApprovals > 0 &&
        item(
          r.approvals.length >= r.requiredApprovals,
          <>
            {t.approvals(r.approvals.length, r.requiredApprovals)}{r.approvals.length > 0 && <span className="text-muted"> ({r.approvals.join(", ")})</span>}
          </>,
          "approvals",
        )}
      {r.changesRequestedBy.length > 0 && item(false, <>{t.changesRequestedBy} {r.changesRequestedBy.join(", ")}</>, "changes")}
      {r.pendingRequired.length > 0 && item(false, <>{t.pendingRequired} {r.pendingRequired.join(", ")}</>, "required")}
      {r.codeOwners && <CodeOwnerItems owners={r.codeOwners} item={item} />}
      {r.requiredChecks.map((c) =>
        item(
          c.state === "success",
          <>
            {t.check} <span className="font-mono">{c.context}</span>: {t.checkState[c.state ?? "none"]}
          </>,
          `check-${c.context}`,
        ),
      )}
      {r.patterns.length > 0 && (
        <li className="text-xs text-muted">
          {t.protectionRule} <span className="font-mono">{r.patterns.join(", ")}</span>
        </li>
      )}
    </ul>
  );
}

/** Code owner groups still waiting: one approval among the owners of a group is enough (ADR-073 §6). */
function CodeOwnerItems({ owners, item }: { owners: NonNullable<PullRequirements["codeOwners"]>; item: (ok: boolean, text: ReactNode, key: string) => ReactNode }) {
  const t = useMessages().review.conversation;
  if (owners.unavailable === "too_many_files") return item(false, <>{t.codeOwnersTooMany}</>, "owners");
  if (owners.pending.length === 0) return item(true, <>{t.codeOwnersApproved}</>, "owners");
  return (
    <>
      {owners.pending.map((g) =>
        item(
          false,
          <span data-testid="code-owner-pending">
            {t.codeOwnerPending} {g.owners.join(` ${t.or} `)}{" "}
            <span className="text-muted">
              ({t.fileCount(g.files)} <span className="font-mono">{g.sample.join(", ")}</span>
              {g.files > g.sample.length && " …"})
            </span>
          </span>,
          `owners-${g.owners.join(",")}`,
        ),
      )}
    </>
  );
}

function CommentForm({ fullName, base, pr, refresh }: { fullName: string; base: string; pr: PullRequestDetail; refresh: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  const [body, setBody] = useState("");
  const m = useMessages();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!body.trim()) return;
    if (await run(() => api(`${base}/comments`, { method: "POST", body: { body } }))) {
      setBody("");
      await refresh();
    }
  }

  async function setState(action: "close" | "reopen") {
    if (await run(() => api(`${base}/${action}`, { method: "POST" }))) await refresh();
  }

  return (
    <form onSubmit={submit} aria-label={m.review.common.addComment} className="flex flex-col gap-2 rounded-md border border-line bg-canvas p-3">
      <label className="flex items-center gap-2 text-sm font-semibold">
        <CommentIcon /> {m.review.common.addComment}
      </label>
      <MentionTextarea
        repo={fullName}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        rows={5}
        maxLength={65536}
        aria-label={m.review.common.comment}
        placeholder={m.review.common.markdown}
        className={`${inputClass} font-mono`}
      />
      {error && <Alert>{error}</Alert>}
      <div className="flex flex-wrap justify-end gap-2">
        {pr.viewer.canClose && (
          <Button type="button" variant="secondary" disabled={busy} onClick={() => setState("close")} leading={<PullRequestClosedIcon className="text-danger" />}>
            {m.review.conversation.closePull}
          </Button>
        )}
        {pr.viewer.canReopen && (
          <Button type="button" variant="secondary" disabled={busy} onClick={() => setState("reopen")}>
            {m.review.common.reopen}
          </Button>
        )}
        <Button type="submit" disabled={busy || !body.trim()}>
          {m.review.common.submitComment}
        </Button>
      </div>
    </form>
  );
}

// --- reviewers -----------------------------------------------------------------

const VERDICT_ICON: Record<NonNullable<PullReviewer["verdict"]>, ReactNode> = {
  approved: <CheckIcon className="text-success" />,
  changes_requested: <AlertIcon className="text-danger" />,
  commented: <CommentIcon className="text-muted" />,
};

/**
 * Requested reviewers first, then people who reviewed unasked, each with
 * their verdict (ADR-043 §6, §8). Marking someone required needs
 * pull_request.create; removing a required reviewer or the mark needs
 * repository.settings. The PUT always carries the requested list and the
 * required marks, so nothing is dropped by accident.
 */
function Reviewers({ base, pr, refresh }: { base: string; pr: PullRequestDetail; refresh: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  const [adding, setAdding] = useState(false);
  const m = useMessages();
  const t = m.review.conversation;
  const requested = pr.reviewers.filter((r) => r.requestedAt !== null);
  const names = requested.map((r) => r.user.username);
  const required = requested.filter((r) => r.required).map((r) => r.user.username);
  const put = (usernames: string[], req: string[]) =>
    run(() => api(`${base}/reviewers`, { method: "PUT", body: { usernames, required: req.filter((n) => usernames.includes(n)) } })).then((ok) =>
      ok ? refresh().then(() => true) : false,
    );
  const canChange = pr.viewer.canRequestReviewers;
  const canLoosen = canChange && pr.viewer.canManageReviews;

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get("username") ?? "").trim().toLowerCase();
    if (!name || names.includes(name)) return;
    if (await put([...names, name], required)) setAdding(false);
  }

  return (
    <section aria-labelledby="reviewers-heading" className="flex flex-col gap-2 border-b border-line pb-4">
      <div className="flex items-center justify-between">
        <h4 id="reviewers-heading" className="flex items-center gap-1.5 text-xs font-semibold text-muted">
          <PeopleIcon size={14} /> {t.reviewers}
        </h4>
        {canChange && !adding && requested.length < 10 && (
          <Button size="sm" variant="invisible" onClick={() => setAdding(true)}>
            {m.review.common.add}
          </Button>
        )}
      </div>
      {pr.reviewers.length === 0 ? (
        <p className="text-xs text-muted">{t.noReviewers}</p>
      ) : (
        <ul className="flex flex-col gap-1.5" aria-label={t.reviewers}>
          {pr.reviewers.map((r) => {
            const name = r.user.username;
            const isRequested = r.requestedAt !== null;
            const verdict = r.verdict ? { icon: VERDICT_ICON[r.verdict], text: t.verdict[r.verdict] } : null;
            return (
              <li key={name} className="flex flex-wrap items-center gap-2" data-testid={`reviewer-${name}`}>
                <Avatar name={name} size={20} />
                <span className="min-w-0 flex-1 truncate">{name}</span>
                {r.required && <Label tone="attention">{t.required}</Label>}
                {r.codeOwner && <Label>{t.codeOwner}</Label>}
                {verdict ? (
                  <span title={verdict.text} aria-label={verdict.text} className="flex">
                    {verdict.icon}
                  </span>
                ) : (
                  isRequested && (
                    <span title={t.awaiting} aria-label={t.awaiting} className="flex text-muted">
                      <DotIcon />
                    </span>
                  )
                )}
                {isRequested && canChange && !r.required && (
                  <Button size="sm" variant="invisible" disabled={busy} onClick={() => put(names, [...required, name])} aria-label={t.makeRequiredLabel(name)}>
                    {t.makeRequired}
                  </Button>
                )}
                {isRequested && canLoosen && r.required && (
                  <Button size="sm" variant="invisible" disabled={busy} onClick={() => put(names, required.filter((n) => n !== name))} aria-label={t.makeOptionalLabel(name)}>
                    {t.makeOptional}
                  </Button>
                )}
                {isRequested && canChange && (!r.required || canLoosen) && (
                  <IconButton
                    size="sm"
                    label={t.removeReviewer(name)}
                    icon={<XIcon />}
                    disabled={busy}
                    onClick={() => put(names.filter((n) => n !== name), required)}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
      {adding && (
        <form onSubmit={add} aria-label={t.addReviewer} className="flex flex-col gap-2">
          <UserPicker label={m.review.common.user} name="username" required />
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={busy}>
              {m.review.common.add}
            </Button>
            <Button type="button" size="sm" variant="invisible" onClick={() => setAdding(false)}>
              {m.review.common.cancel}
            </Button>
          </div>
        </form>
      )}
      {error && <Alert>{error}</Alert>}
    </section>
  );
}
