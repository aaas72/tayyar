"use client";

import { SUGGESTION_BATCH_MAX, SUGGESTION_MESSAGE_MAX, suggestionMessage, type ApplySuggestionsResponse, type PullLineComment } from "@tayyar/shared";
import Link from "next/link";
import { createContext, useCallback, useContext, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Alert, Button, Label, inputClass } from "@/components/ui";
import { api } from "@/lib/api";
import { pullMessage } from "@/lib/pull";
import { commitHref, shortOid } from "@/lib/repo";
import { useLocale, useMessages } from "@/i18n";

type Apply = (ids: string[], message: string) => Promise<string | null>;

interface SuggestionsValue {
  fullName: string;
  /** the pull request is open: new suggestions can be written */
  open: boolean;
  batch: string[];
  toggle: (id: string) => void;
  /** applies; returns an error text or null */
  apply: Apply;
}

const SuggestionsContext = createContext<SuggestionsValue | null>(null);

/** Suggestion actions of the page, when it offers them (ADR-072 §6). */
export const useSuggestions = () => useContext(SuggestionsContext);

/**
 * Applying code suggestions on a pull request page (ADR-072 §6): one at a
 * time from its box, or several collected with "Add suggestion to batch" and committed
 * together from the bar at the bottom. Commits on the head the page shows.
 */
export function SuggestionProvider({
  fullName,
  base,
  headOid,
  open,
  onApplied,
  children,
}: {
  fullName: string;
  base: string;
  headOid: string;
  open: boolean;
  onApplied: () => Promise<void>;
  children: ReactNode;
}) {
  const [batch, setBatch] = useState<string[]>([]);
  const toggle = useCallback((id: string) => setBatch((b) => (b.includes(id) ? b.filter((x) => x !== id) : b.length >= SUGGESTION_BATCH_MAX ? b : [...b, id])), []);
  const apply = useCallback<Apply>(
    async (ids, message) => {
      try {
        await api<ApplySuggestionsResponse>(`${base}/suggestions/apply`, { method: "POST", body: { comments: ids, expectedHeadOid: headOid, ...(message.trim() ? { message: message.trim() } : {}) } });
      } catch (err) {
        return pullMessage(err);
      }
      setBatch((b) => b.filter((x) => !ids.includes(x)));
      await onApplied();
      return null;
    },
    [base, headOid, onApplied],
  );
  const value = useMemo(() => ({ fullName, open, batch, toggle, apply }), [fullName, open, batch, toggle, apply]);
  return (
    <SuggestionsContext.Provider value={value}>
      {children}
      {batch.length > 0 && <BatchBar batch={batch} clear={() => setBatch([])} apply={apply} />}
    </SuggestionsContext.Provider>
  );
}

function BatchBar({ batch, clear, apply }: { batch: string[]; clear: () => void; apply: Apply }) {
  const [composing, setComposing] = useState(false);
  const m = useMessages();
  return (
    <div className="sticky bottom-0 z-20 rounded-md border border-accent-emphasis/40 bg-canvas shadow-lg" data-testid="suggestion-batch" role="region" aria-label={m.review.suggestions.batch}>
      <div className="flex flex-wrap items-center gap-2 px-4 py-2 text-sm">
        <span className="flex-1">
          <strong>{batch.length}</strong> {m.review.suggestions.selected}
        </span>
        <Button type="button" size="sm" variant="invisible" onClick={clear}>
          {m.review.common.cancel}
        </Button>
        {!composing && (
          <Button type="button" size="sm" onClick={() => setComposing(true)}>
            {m.review.suggestions.commitBatch(batch.length)}
          </Button>
        )}
      </div>
      {composing && <CommitForm count={batch.length} onCancel={() => setComposing(false)} onCommit={(message) => apply(batch, message)} />}
    </div>
  );
}

/** The commit message, then apply; an error stays on screen. */
function CommitForm({ count, onCancel, onCommit }: { count: number; onCancel: () => void; onCommit: (message: string) => Promise<string | null> }) {
  const { locale } = useLocale();
  const [message, setMessage] = useState(() => suggestionMessage(count, locale));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const m = useMessages();
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    const failed = await onCommit(message);
    setBusy(false);
    setError(failed);
    if (!failed) onCancel();
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-2 border-t border-line px-3 py-2" aria-label={m.review.suggestions.messageForm}>
      <label className="flex flex-col gap-1 text-xs font-semibold">
        {m.review.common.commitMessage}
        <input
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          maxLength={SUGGESTION_MESSAGE_MAX}
          required
          className={`${inputClass} text-sm font-normal`}
          autoFocus
        />
      </label>
      {error && <Alert>{error}</Alert>}
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="invisible" onClick={onCancel}>
          {m.review.common.cancel}
        </Button>
        <Button type="submit" size="sm" disabled={busy || !message.trim()}>
          {count === 1 ? m.review.suggestions.commitOne : m.review.suggestions.commitMany(count)}
        </Button>
      </div>
    </form>
  );
}

const STATE_LABEL: Partial<Record<NonNullable<PullLineComment["suggestion"]>["state"], { tone: "attention" | "neutral"; text: "outdated" | "oldSide" | "closed" }>> = {
  outdated: { tone: "attention", text: "outdated" },
  old_side: { tone: "neutral", text: "oldSide" },
  closed: { tone: "neutral", text: "closed" },
};

/**
 * A suggestion as a small diff (ADR-072 §6): the lines it replaces ("−",
 * from the thread's stored snippet) and the new ones ("+"). Text only.
 */
export function SuggestionBox({ comment, original, lines }: { comment: PullLineComment; original: readonly string[]; lines: readonly string[] }) {
  const ctx = useSuggestions();
  const [applying, setApplying] = useState(false);
  const suggestion = comment.suggestion!;
  const inBatch = ctx?.batch.includes(comment.id) ?? false;
  const label = STATE_LABEL[suggestion.state];
  const canApply = suggestion.viewer.canApply && ctx !== null;
  const t = useMessages().review.suggestions;
  return (
    <div className="overflow-hidden rounded-md border border-line" data-testid="suggestion" data-state={suggestion.state}>
      <div className="flex flex-wrap items-center gap-2 border-b border-line bg-subtle px-3 py-1.5 text-xs">
        <span className="font-semibold">{t.suggested}</span>
        {suggestion.applied && (
          <Label tone="success">
            {t.applied}
            {ctx && (
              <>
                {" · "}
                <Link href={commitHref(ctx.fullName, suggestion.applied.commit)} className="font-mono hover:underline">
                  {shortOid(suggestion.applied.commit)}
                </Link>
              </>
            )}
            {suggestion.applied.by ? ` · ${suggestion.applied.by.username}` : ""}
          </Label>
        )}
        {label && <Label tone={label.tone}>{t[label.text]}</Label>}
        {inBatch && <Label tone="attention">{t.inBatch}</Label>}
      </div>
      <pre className="overflow-x-auto font-mono text-xs leading-5" aria-label={t.diff}>
        {original.map((l, i) => (
          <div key={`o${i}`} className="bg-danger-subtle px-3 whitespace-pre">
            <span className="mr-1 inline-block w-3 select-none text-muted" aria-hidden>
              −
            </span>
            {l}
          </div>
        ))}
        {lines.map((l, i) => (
          <div key={`n${i}`} className="bg-success-subtle px-3 whitespace-pre">
            <span className="mr-1 inline-block w-3 select-none text-muted" aria-hidden>
              +
            </span>
            {l}
          </div>
        ))}
        {lines.length === 0 && <div className="px-3 font-sans text-muted italic">{t.linesRemoved}</div>}
      </pre>
      {canApply && !applying && (
        <div className="flex flex-wrap justify-end gap-2 border-t border-line bg-subtle px-3 py-1.5">
          <Button type="button" size="sm" variant="secondary" onClick={() => ctx.toggle(comment.id)} aria-pressed={inBatch}>
            {inBatch ? t.removeFromBatch : t.addToBatch}
          </Button>
          <Button type="button" size="sm" onClick={() => setApplying(true)}>
            {t.apply}
          </Button>
        </div>
      )}
      {canApply && applying && <CommitForm count={1} onCancel={() => setApplying(false)} onCommit={(message) => ctx.apply([comment.id], message)} />}
    </div>
  );
}
