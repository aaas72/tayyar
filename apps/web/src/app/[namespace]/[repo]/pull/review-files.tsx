"use client";

import { REVIEW_COMMENT_BATCH_MAX, SUGGESTION_RANGE_MAX, type DiffFile, type DiffLine, type PullCodeOwners, type PullFiles, type PullRequestDetail, type PullThread, type PullThreadList } from "@tayyar/shared";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { DiffView, type CommentClick } from "@/components/diff-view";
import { CheckIcon, CommentIcon, TrashIcon } from "@/components/icons";
import { Markdown } from "@/components/markdown";
import { Alert, Box, Button, IconButton, Label, inputClass } from "@/components/ui";
import { ApiError, api } from "@/lib/api";
import { anchorKey, lineAnchor, lineKeys, pullApi, pullMessage, type LineAnchor } from "@/lib/pull";
import { diffLines, lineRangeText } from "@/lib/suggestion";
import { ReviewThread, SuggestButton, useReviewAction, withSuggestion } from "./review-thread";
import { SuggestionProvider } from "./suggestions";
import { MentionTextarea } from "@/components/mention-textarea";
import { useMessages } from "@/i18n";

/** A line or range (startLine–line, ADR-072 §1) being commented on. */
type Target = LineAnchor & { startLine?: number };
type Draft = Target & { id: number; body: string };
/** The comment form's place: the target, the line first clicked and the hunk (a range stays in one). */
type Composing = Target & { from: number; hunk: number; file: DiffFile };
type Action = "comment" | "approve" | "request_changes";

/**
 * Files changed with review (ADR-043 §10, §12): a "+" on diff lines opens
 * a comment form; comments wait in the browser (no server-side pending
 * review) until "Finish your review" sends them in one review with a
 * verdict, on the head this page shows. Threads sit under their current
 * line; outdated ones are listed in Conversation.
 */
export function PullFilesTab({ fullName, pr, reload }: { fullName: string; pr: PullRequestDetail; reload: () => Promise<void> }) {
  const base = pullApi(fullName, pr.number);
  const [data, setData] = useState<PullFiles | null>(null);
  const [owners, setOwners] = useState<PullCodeOwners | null>(null);
  const [threads, setThreads] = useState<PullThread[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [composing, setComposing] = useState<Composing | null>(null);
  const [composeBody, setComposeBody] = useState("");
  const [rangeNote, setRangeNote] = useState<string | null>(null);
  const [panel, setPanel] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const canReview = pr.viewer.canReview;
  const m = useMessages();

  const loadThreads = useCallback(
    () => api<PullThreadList>(`${base}/threads`).then((t) => setThreads(t.threads), (err) => setError(pullMessage(err))),
    [base],
  );
  useEffect(() => {
    api<PullFiles>(`${base}/files`).then(setData, (err) => setError(pullMessage(err)));
    // owner labels are extra: the diff shows without them
    api<PullCodeOwners>(`${base}/code-owners`).then(setOwners, () => setOwners(null));
    void loadThreads();
  }, [base, pr.headOid, loadThreads]);

  const byLine = useMemo(() => {
    const map = new Map<string, PullThread[]>();
    for (const t of threads) {
      if (t.outdated || t.line === null) continue;
      const key = anchorKey({ path: t.path, side: t.side, line: t.line });
      map.set(key, [...(map.get(key) ?? []), t]);
    }
    return map;
  }, [threads]);
  const outdated = threads.filter((t) => t.outdated).length;

  if (error && !data) return <Alert>{error}</Alert>;
  if (!data) return null;

  const addDraft = ({ path, side, line, startLine }: Composing, body: string) => {
    setDrafts((d) => [...d, { path, side, line, ...(startLine ? { startLine } : {}), body, id: (d.at(-1)?.id ?? 0) + 1 }]);
    setComposing(null);
    setComposeBody("");
  };

  // "+" starts a comment on a line; Shift with it extends the open one to a range in the same hunk and side
  const comment = (file: DiffFile, line: DiffLine, { hunk, extend }: CommentClick) => {
    const at = lineAnchor(file, line);
    if (!at) return;
    setRangeNote(null);
    if (extend && composing && composing.path === at.path && composing.side === at.side && composing.hunk === hunk && composing.from !== at.line) {
      const start = Math.min(composing.from, at.line);
      const end = Math.max(composing.from, at.line);
      if (end - start + 1 > SUGGESTION_RANGE_MAX) {
        setRangeNote(m.review.files.rangeMax(SUGGESTION_RANGE_MAX));
        return;
      }
      setComposing({ ...composing, line: end, startLine: start });
      return;
    }
    if (composing && !extend && composeBody.trim() && anchorKey(composing) !== anchorKey(at)) setComposeBody("");
    setComposing({ ...at, from: at.line, hunk, file });
  };
  const selected = (file: DiffFile, line: DiffLine) => {
    if (!composing?.startLine) return false;
    const at = lineAnchor(file, line);
    return !!at && at.path === composing.path && at.side === composing.side && at.line >= composing.startLine && at.line <= composing.line;
  };

  const below = (file: DiffFile, line: DiffLine) => {
    const keys = lineKeys(file, line);
    const here = keys.flatMap((k) => byLine.get(k) ?? []);
    const mine = drafts.filter((d) => keys.includes(anchorKey(d)));
    const formHere = composing !== null && keys[0] === anchorKey(composing);
    if (here.length === 0 && mine.length === 0 && !formHere) return null;
    return (
      <div className="flex max-w-3xl flex-col gap-2">
        {here.map((t) => (
          <ReviewThread key={t.id} fullName={fullName} base={base} thread={t} onChanged={loadThreads} />
        ))}
        {mine.map((d) => (
          <DraftCard key={d.id} draft={d} onRemove={() => setDrafts((all) => all.filter((x) => x.id !== d.id))} />
        ))}
        {formHere && (
          <DraftForm
            fullName={fullName}
            target={composing}
            body={composeBody}
            setBody={setComposeBody}
            full={drafts.length >= REVIEW_COMMENT_BATCH_MAX}
            onAdd={(body) => addDraft(composing, body)}
            onCancel={() => {
              setComposing(null);
              setComposeBody("");
            }}
          />
        )}
      </div>
    );
  };

  const reloadAll = () => Promise.all([reload(), loadThreads()]).then(() => undefined);

  return (
    <SuggestionProvider fullName={fullName} base={base} headOid={pr.headOid} open={pr.state === "open"} onApplied={reloadAll}>
      <div className="flex flex-col gap-3">
        {canReview && (
          <ReviewBar
            fullName={fullName}
            base={base}
            pr={pr}
            drafts={drafts}
            open={panel}
            setOpen={setPanel}
            onSent={async (text) => {
              setDrafts([]);
              setPanel(false);
              setNotice(text);
              await Promise.all([reload(), loadThreads()]);
            }}
          />
        )}
        {notice && <Alert kind="success">{notice}</Alert>}
        {error && <Alert>{error}</Alert>}
        {rangeNote && <Alert kind="warning">{rangeNote}</Alert>}
        {outdated > 0 && (
          <p className="text-xs text-muted">
            {m.review.files.outdatedThreads(outdated)}
          </p>
        )}
        <DiffView
          diff={data.diff}
          slots={{
            below,
            fileExtra: (file: DiffFile) => <FileOwners owners={owners} file={file} />,
            ...(canReview && pr.state === "open"
              ? {
                  commentable: (file: DiffFile, line: DiffLine) => lineAnchor(file, line) !== null,
                  onComment: comment,
                  selected,
                }
              : {}),
          }}
        />
      </div>
    </SuggestionProvider>
  );
}

/**
 * The file's code owners in its header (ADR-073 §9), from the target
 * branch's CODEOWNERS; a renamed file has the owners of both paths. A
 * check marks owners whose approval counts now.
 */
export function FileOwners({ owners, file }: { owners: PullCodeOwners | null; file: DiffFile }) {
  const m = useMessages();
  if (!owners?.source) return null;
  const paths = [file.oldPath, file.newPath].filter((p): p is string => p !== null);
  const list = new Map<string, boolean>();
  for (const f of owners.files) {
    if (!paths.includes(f.path)) continue;
    for (const o of f.owners) list.set(o.username, (list.get(o.username) ?? false) || o.approved);
  }
  if (list.size === 0) return null;
  return (
    <span className="ml-auto flex flex-wrap items-center gap-1 text-muted" data-testid="file-owners" title={m.review.files.ownersTitle(owners.source.path)}>
      <span>{m.review.files.codeOwner}</span>
      {[...list].map(([name, approved]) => (
        <Label key={name} tone={approved ? "success" : "neutral"} icon={approved ? <CheckIcon size={12} label={m.review.files.approved} /> : undefined}>
          {name}
        </Label>
      ))}
    </span>
  );
}

function DraftForm({
  fullName,
  target,
  body,
  setBody,
  full,
  onAdd,
  onCancel,
}: {
  fullName: string;
  target: Composing;
  body: string;
  setBody: (v: string | ((v: string) => string)) => void;
  full: boolean;
  onAdd: (body: string) => void;
  onCancel: () => void;
}) {
  // suggestions replace lines of the new side (ADR-072 §2)
  const m = useMessages();
  const lines = target.side === "new" ? diffLines(target.file, "new", target.startLine ?? target.line, target.line) : null;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (body.trim() && !full) onAdd(body);
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-2 rounded-md border border-line bg-subtle p-2" aria-label={m.review.files.lineComment}>
      <p className="text-xs text-muted" data-testid="comment-target">
        {target.side === "old" ? m.review.files.oldSide : m.review.files.newSide} {lineRangeText(target.startLine, target.line)}
        {!target.startLine && m.review.files.rangeHint}
      </p>
      <MentionTextarea
        repo={fullName}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        rows={3}
        maxLength={65536}
        aria-label={m.review.files.lineComment}
        placeholder={m.review.common.markdown}
        className={`${inputClass} font-mono text-sm`}
        autoFocus
      />
      {full && <p className="text-xs text-danger">{m.review.files.batchFull(REVIEW_COMMENT_BATCH_MAX)}</p>}
      <div className="flex justify-end gap-2">
        {lines && <SuggestButton onClick={() => setBody((b) => withSuggestion(b, lines))} />}
        <span className="flex-1" />
        <Button type="button" size="sm" variant="invisible" onClick={onCancel}>
          {m.review.common.cancel}
        </Button>
        <Button type="submit" size="sm" disabled={!body.trim() || full}>
          {m.review.files.addToReview}
        </Button>
      </div>
    </form>
  );
}

function DraftCard({ draft, onRemove }: { draft: Draft; onRemove: () => void }) {
  const m = useMessages();
  return (
    <div className="flex flex-col gap-1 rounded-md border border-attention/50 bg-canvas px-3 py-2" data-testid="draft-comment">
      <div className="flex items-center gap-2 text-xs">
        <Label tone="attention">{m.review.files.pending}</Label>
        <span className="font-mono text-muted">{lineRangeText(draft.startLine, draft.line)}</span>
        <span className="text-muted">{m.review.files.publishedOnSubmit}</span>
        <span className="flex-1" />
        <IconButton size="sm" label={m.review.files.deletePending} icon={<TrashIcon />} onClick={onRemove} />
      </div>
      <div className="text-sm">
        <Markdown>{draft.body}</Markdown>
      </div>
    </div>
  );
}

const ACTIONS: Action[] = ["comment", "approve", "request_changes"];

function ReviewBar({
  fullName,
  base,
  pr,
  drafts,
  open,
  setOpen,
  onSent,
}: {
  fullName: string;
  base: string;
  pr: PullRequestDetail;
  drafts: Draft[];
  open: boolean;
  setOpen: (v: boolean) => void;
  onSent: (notice: string) => Promise<void>;
}) {
  const [body, setBody] = useState("");
  const [action, setAction] = useState<Action>("comment");
  const { busy, error, run } = useReviewAction();
  const [lineError, setLineError] = useState<string | null>(null);
  const m = useMessages();
  const t = m.review.files;
  const needsText = action !== "approve" && !body.trim() && drafts.length === 0;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLineError(null);
    const comments = drafts.map(({ path, side, line, startLine, body }) => ({ path, side, line, ...(startLine ? { startLine } : {}), body }));
    let failed: unknown = null;
    const ok = await run(async () => {
      try {
        await api(`${base}/reviews`, { method: "POST", body: { action, body, expectedHeadOid: pr.headOid, comments } });
      } catch (err) {
        failed = err;
        throw err;
      }
    });
    if (ok) {
      setBody("");
      setAction("comment");
      await onSent(action === "approve" ? t.sentApprove : action === "request_changes" ? t.sentChanges : t.sentComment);
    } else if (failed instanceof ApiError && failed.code === "line_not_in_diff") {
      const index = failed.details.index;
      const d = typeof index === "number" ? drafts[index] : undefined;
      if (d) setLineError(t.lineGone(d.path, d.line));
    }
  }

  return (
    <Box className="border-accent-emphasis/40" data-testid="review-bar">
      <div className="flex flex-wrap items-center gap-2 px-4 py-2 text-sm">
        <CommentIcon className="text-muted" />
        <span className="flex-1">{drafts.length === 0 ? t.barHint : t.pendingCount(drafts.length)}</span>
        {pr.state === "open" && (
          <Button type="button" size="sm" variant={open ? "secondary" : "primary"} onClick={() => setOpen(!open)} aria-expanded={open}>
            {t.finish}{drafts.length > 0 ? ` (${drafts.length})` : ""}
          </Button>
        )}
      </div>
      {open && (
        <form onSubmit={submit} aria-label={t.submit} className="flex flex-col gap-3 border-t border-line px-4 py-3 text-sm">
          <MentionTextarea
            repo={fullName}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={4}
            maxLength={65536}
            aria-label={t.summary}
            placeholder={t.summaryPlaceholder}
            className={`${inputClass} font-mono`}
          />
          <fieldset className="flex flex-col gap-2">
            <legend className="sr-only">{t.decision}</legend>
            {ACTIONS.map((a) => {
              const disabled = a !== "comment" && !pr.viewer.canApprove;
              return (
                <label key={a} className={`flex items-start gap-2 ${disabled ? "opacity-50" : ""}`}>
                  <input type="radio" name="action" value={a} checked={action === a} disabled={disabled} onChange={() => setAction(a)} className="mt-1" />
                  <span>
                    <span className="font-semibold">{t.actions[a].label}</span>
                    <span className="block text-xs text-muted">{t.actions[a].hint}</span>
                  </span>
                </label>
              );
            })}
            {!pr.viewer.canApprove && (
              <p className="text-xs text-muted">
                {pr.viewer.canEdit ? t.ownPull : t.needsRole}
              </p>
            )}
          </fieldset>
          {lineError && <Alert>{lineError}</Alert>}
          {error && !lineError && <Alert>{error}</Alert>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="invisible" onClick={() => setOpen(false)}>
              {m.review.common.cancel}
            </Button>
            <Button type="submit" disabled={busy || needsText}>
              {t.submit}
            </Button>
          </div>
        </form>
      )}
    </Box>
  );
}
