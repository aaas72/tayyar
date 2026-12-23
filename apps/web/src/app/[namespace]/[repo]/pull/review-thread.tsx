"use client";

import { splitSuggestion, type PullLineComment, type PullThread } from "@tayyar/shared";
import { useCallback, useState, type FormEvent } from "react";
import { CheckIcon, PencilIcon, TrashIcon } from "@/components/icons";
import { Markdown } from "@/components/markdown";
import { Alert, Avatar, Button, IconButton, Label, RelativeTime, inputClass } from "@/components/ui";
import { api } from "@/lib/api";
import { pullMessage } from "@/lib/pull";
import { lineRangeText, suggestionBlock, threadLines } from "@/lib/suggestion";
import { MentionTextarea } from "@/components/mention-textarea";
import { SuggestionBox, useSuggestions } from "./suggestions";
import { useMessages } from "@/i18n";

type Run = (action: () => Promise<unknown>) => Promise<boolean>;

export function useReviewAction(): { busy: boolean; error: string | null; run: Run } {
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
  return { busy, error, run };
}

const SNIPPET_ROW: Record<string, string> = { "+": "bg-success-subtle", "-": "bg-danger-subtle" };

/** The stored diff lines a thread was written on (text only). */
export function HunkSnippet({ hunk }: { hunk: string }) {
  if (!hunk) return null;
  return (
    <pre className="overflow-x-auto border-b border-line font-mono text-xs leading-5" data-testid="thread-snippet">
      {hunk.split("\n").map((l, i) => (
        <div key={i} className={`px-3 whitespace-pre ${SNIPPET_ROW[l[0] ?? ""] ?? ""}`}>
          {l}
        </div>
      ))}
    </pre>
  );
}

/**
 * A line comment thread (ADR-043 §10–11): root and replies, reply form,
 * resolve, edit and delete as the API allows (`viewer`). With `context` the
 * path, line and stored snippet are shown (Conversation), without it the thread
 * sits under its line in the diff. Resolved threads start collapsed.
 */
export function ReviewThread({
  fullName,
  base,
  thread,
  context = false,
  onChanged,
}: {
  fullName: string;
  base: string;
  thread: PullThread;
  context?: boolean;
  onChanged: () => Promise<void>;
}) {
  const [open, setOpen] = useState(!thread.resolved);
  const [replying, setReplying] = useState(false);
  const [reply, setReply] = useState("");
  const { busy, error, run } = useReviewAction();
  const rootDeleted = thread.comments[0]?.deleted ?? true;
  const suggestions = useSuggestions();
  const original = threadLines(thread);
  // a reply may suggest on the thread's lines while they are unchanged (ADR-072 §2)
  const m = useMessages();
  const t = m.review.thread;
  const canSuggest = !!suggestions?.open && thread.side === "new" && !thread.outdated && thread.line !== null;

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!reply.trim()) return;
    if (await run(() => api(`${base}/threads/${thread.id}/replies`, { method: "POST", body: { body: reply } }))) {
      setReply("");
      setReplying(false);
      await onChanged();
    }
  }

  async function resolve() {
    if (await run(() => api(`${base}/threads/${thread.id}/resolution`, { method: "PUT", body: { resolved: !thread.resolved } }))) {
      setOpen(thread.resolved);
      await onChanged();
    }
  }

  return (
    <section
      className="overflow-hidden rounded-md border border-line bg-canvas"
      data-testid="review-thread"
      aria-label={t.label(thread.path, lineRangeText(thread.line === null ? thread.originalStartLine : thread.startLine, thread.line ?? thread.originalLine))}
    >
      {(context || thread.resolved || thread.outdated) && (
        <header className="flex flex-wrap items-center gap-2 border-b border-line bg-subtle px-3 py-1.5 text-xs">
          {context && (
            <span className="min-w-0 truncate font-mono font-semibold">
              {thread.path}
              <span className="font-normal text-muted">
                {" "}
                · {thread.side === "old" ? t.oldSide : t.newSide} {lineRangeText(thread.line === null ? thread.originalStartLine : thread.startLine, thread.line ?? thread.originalLine)}
              </span>
            </span>
          )}
          {thread.outdated && <Label tone="attention">{t.outdated}</Label>}
          {thread.resolved && (
            <Label tone="success" icon={<CheckIcon size={12} />}>
              {t.resolved}{thread.resolvedBy ? ` · ${thread.resolvedBy.username}` : ""}
            </Label>
          )}
          <span className="flex-1" />
          {thread.resolved && (
            <button type="button" className="text-muted hover:text-fg hover:underline" aria-expanded={open} onClick={() => setOpen(!open)}>
              {open ? t.hide : t.show}
            </button>
          )}
        </header>
      )}
      {open && (
        <>
          {context && <HunkSnippet hunk={thread.diffHunk} />}
          <ol className="divide-y divide-line-muted">
            {thread.comments.map((c) => (
              <li key={c.id}>
                <LineComment fullName={fullName} base={base} comment={c} original={original} onChanged={onChanged} />
              </li>
            ))}
          </ol>
          <div className="flex flex-col gap-2 border-t border-line bg-subtle px-3 py-2">
            {replying ? (
              <form onSubmit={send} className="flex flex-col gap-2" aria-label={t.reply}>
                <MentionTextarea
                  repo={fullName}
                  value={reply}
                  onChange={(e) => setReply(e.target.value)}
                  rows={3}
                  maxLength={65536}
                  aria-label={t.replyField}
                  placeholder={m.review.common.markdown}
                  className={`${inputClass} font-mono text-sm`}
                  autoFocus
                />
                <div className="flex justify-end gap-2">
                  {canSuggest && <SuggestButton onClick={() => setReply((r) => withSuggestion(r, original))} />}
                  <span className="flex-1" />
                  <Button type="button" size="sm" variant="invisible" onClick={() => setReplying(false)}>
                    {m.review.common.cancel}
                  </Button>
                  <Button type="submit" size="sm" disabled={busy || !reply.trim()}>
                    {t.reply}
                  </Button>
                </div>
              </form>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                {thread.viewer.canReply && !rootDeleted && (
                  <button
                    type="button"
                    className={`${inputClass} flex-1 cursor-text py-1 text-left text-sm text-muted`}
                    onClick={() => setReplying(true)}
                  >
                    {t.writeReply}
                  </button>
                )}
                {thread.viewer.canResolve && (
                  <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={resolve}>
                    {thread.resolved ? m.review.common.reopen : t.resolve}
                  </Button>
                )}
              </div>
            )}
            {error && <Alert>{error}</Alert>}
          </div>
        </>
      )}
    </section>
  );
}

/** The text with a suggestion block of `lines` added at its end. */
export const withSuggestion = (text: string, lines: readonly string[]) => `${text}${text && !text.endsWith("\n") ? "\n" : ""}${suggestionBlock(lines)}\n`;

/** Puts the commented lines in a ```suggestion block to edit (ADR-072 §6). */
export function SuggestButton({ onClick }: { onClick: () => void }) {
  const t = useMessages().review.thread;
  return (
    <Button type="button" size="sm" variant="secondary" onClick={onClick} title={t.suggestTitle}>
      {t.suggest}
    </Button>
  );
}

/** A comment body; its one suggestion block shown as a box between the text before and after it. */
function CommentBody({ comment, original }: { comment: PullLineComment; original: readonly string[] }) {
  const m = useMessages();
  const split = comment.suggestion && comment.suggestion.state !== "many" ? splitSuggestion(comment.body) : null;
  if (!split) {
    return (
      <div className="flex flex-col gap-1.5 text-sm">
        <Markdown mentions={comment.mentions}>{comment.body}</Markdown>
        {comment.suggestion?.state === "many" && <p className="text-xs text-muted">{m.review.thread.manySuggestions}</p>}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1.5 text-sm">
      {split.before.trim() && <Markdown mentions={comment.mentions}>{split.before}</Markdown>}
      <SuggestionBox comment={comment} original={original} lines={split.lines} />
      {split.after.trim() && <Markdown mentions={comment.mentions}>{split.after}</Markdown>}
    </div>
  );
}

function LineComment({
  fullName,
  base,
  comment,
  original,
  onChanged,
}: {
  fullName: string;
  base: string;
  comment: PullLineComment;
  original: readonly string[];
  onChanged: () => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const { busy, error, run } = useReviewAction();
  const url = `${base}/review-comments/${comment.id}`;
  const m = useMessages();

  if (comment.deleted) {
    return <p className="px-3 py-2 text-sm text-muted italic">{m.review.common.commentDeleted}</p>;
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
    <div className="flex flex-col gap-1.5 px-3 py-2" data-testid="line-comment">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Avatar name={comment.author.username} size={20} />
        <strong>{comment.author.username}</strong>
        <span className="text-xs text-muted">
          <RelativeTime value={comment.createdAt} />
          {comment.editedAt && m.review.common.edited}
        </span>
        <span className="flex-1" />
        {comment.viewer.canEdit && !editing && <IconButton size="sm" label={m.review.thread.editLineComment} icon={<PencilIcon />} onClick={() => setEditing(true)} />}
        {comment.viewer.canDelete && !confirming && <IconButton size="sm" label={m.review.thread.deleteLineComment} icon={<TrashIcon />} onClick={() => setConfirming(true)} />}
      </div>
      {editing ? (
        <form onSubmit={save} className="flex flex-col gap-2" aria-label={m.review.thread.editLineComment}>
          <MentionTextarea repo={fullName} name="body" defaultValue={comment.body} rows={3} required maxLength={65536} aria-label={m.review.common.comment} className={`${inputClass} font-mono text-sm`} />
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="invisible" onClick={() => setEditing(false)}>
              {m.review.common.cancel}
            </Button>
            <Button type="submit" size="sm" disabled={busy}>
              {m.review.common.save}
            </Button>
          </div>
        </form>
      ) : (
        <CommentBody comment={comment} original={original} />
      )}
      {confirming && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-danger/40 bg-danger-subtle px-3 py-2 text-sm">
          <span className="flex-1">{m.review.thread.confirmDelete}</span>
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
  );
}
