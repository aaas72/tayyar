"use client";

import type { EditContext, FileChange, WebCommitResponse } from "@tayyar/shared";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { BranchIcon } from "@/components/icons";
import { Alert, Button, Field, TextArea, inputClass } from "@/components/ui";
import { useMessages } from "@/i18n";
import { api } from "@/lib/api";
import { commitError, commitsApi } from "@/lib/edit";

/**
 * The commit window of browser edits (ADR-067 §10): message, optional
 * description, and where the commit goes: the branch itself (when its
 * protection allows) or a new branch with a pull request. A native
 * <dialog>: focus stays inside, Escape closes it.
 */
export function CommitDialog({
  open,
  onClose,
  fullName,
  context,
  title,
  defaultMessage,
  changes,
  onDone,
}: {
  open: boolean;
  onClose: () => void;
  fullName: string;
  context: EditContext;
  title?: string;
  defaultMessage: string;
  /** built when the user commits (uploads read the files then) */
  changes: () => FileChange[] | Promise<FileChange[]>;
  onDone: (result: WebCommitResponse) => void;
}) {
  const t = useMessages().ui.commitDialog;
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const branch = context.branch ?? "";
  const [message, setMessage] = useState(defaultMessage);
  const [description, setDescription] = useState("");
  const [target, setTarget] = useState<"direct" | "branch">(context.directAllowed ? "direct" : "branch");
  const [newBranch, setNewBranch] = useState(context.suggestedBranch);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ReturnType<typeof commitError> | null>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      // jsdom has no showModal; the attribute is the non-modal fallback.
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
    } else if (!open && dialog.open) {
      if (typeof dialog.close === "function") dialog.close();
      else dialog.removeAttribute("open");
    }
  }, [open]);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const onCancel = (e: Event) => {
      e.preventDefault();
      if (!busy) onClose();
    };
    dialog.addEventListener("cancel", onCancel);
    return () => dialog.removeEventListener("cancel", onCancel);
  }, [busy, onClose]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await api<WebCommitResponse>(commitsApi(fullName), {
        method: "POST",
        body: {
          branch,
          baseOid: context.headOid,
          message: message.trim(),
          description: description.trim(),
          changes: await changes(),
          target: target === "direct" ? { kind: "direct" } : { kind: "branch", branch: newBranch.trim() },
        },
      });
      onDone(result);
    } catch (err) {
      setError(commitError(err));
    } finally {
      setBusy(false);
    }
  };

  const blocked =
    context.directBlocked === "pull_request_required"
      ? t.blockedPullRequest
      : context.directBlocked === "push_role"
        ? t.blockedPushRole
        : null;
  const [beforeBranch, afterBranch] = t.direct.split("{branch}");

  return (
    <dialog
      ref={ref}
      aria-labelledby={`${id}-title`}
      className="m-auto w-full max-w-lg rounded-lg border border-line bg-canvas p-0 text-fg shadow-xl backdrop:bg-black/40"
    >
      <form onSubmit={submit} className="flex flex-col">
        <h2 id={`${id}-title`} className="border-b border-line px-4 py-3 text-base font-semibold">
          {title ?? t.title}
        </h2>
        <div className="flex flex-col gap-4 px-4 py-4">
          {error && (
            <Alert>
              <span className="flex flex-col gap-1.5">
                <span>{error.message}</span>
                {error.paths && error.paths.length > 0 && (
                  <span className="font-mono text-xs" data-testid="changed-paths">
                    {error.paths.join(", ")}
                  </span>
                )}
                {error.findings && error.findings.length > 0 && (
                  <ul className="list-disc pl-5 font-mono text-xs" aria-label={t.findings}>
                    {error.findings.map((f) => (
                      <li key={`${f.path}:${f.line}:${f.label}`}>
                        {f.path}:{f.line} · {f.label} · {f.preview}
                      </li>
                    ))}
                    {(error.more ?? 0) > 0 && <li>{t.moreFindings(error.more ?? 0)}</li>}
                  </ul>
                )}
              </span>
            </Alert>
          )}
          <Field label={t.message} value={message} onChange={(e) => setMessage(e.target.value)} required maxLength={500} autoFocus />
          <TextArea label={t.description} value={description} onChange={(e) => setDescription(e.target.value)} rows={3} maxLength={10_000} />
          <fieldset className="flex flex-col gap-2.5 text-sm">
            <legend className="mb-1.5 font-semibold">{t.where}</legend>
            <label className={`flex items-start gap-2 ${context.directAllowed ? "" : "text-muted"}`}>
              <input type="radio" name="target" className="mt-1" checked={target === "direct"} disabled={!context.directAllowed} onChange={() => setTarget("direct")} />
              <span className="flex flex-col">
                <span>
                  {beforeBranch}
                  <span className="font-mono font-semibold">{branch}</span>
                  {afterBranch}
                </span>
                {blocked && <span className="text-xs">{blocked}</span>}
              </span>
            </label>
            <label className="flex items-start gap-2">
              <input type="radio" name="target" className="mt-1" checked={target === "branch"} onChange={() => setTarget("branch")} />
              <span>{t.newBranchOption}</span>
            </label>
            {target === "branch" && (
              <label className="ml-6 flex items-center gap-2">
                <BranchIcon className="text-muted" />
                <span className="sr-only">{t.newBranchName}</span>
                <input className={`${inputClass} font-mono`} value={newBranch} onChange={(e) => setNewBranch(e.target.value)} required maxLength={255} aria-label={t.newBranchName} />
              </label>
            )}
          </fieldset>
        </div>
        <div className="flex justify-end gap-2 border-t border-line bg-subtle px-4 py-3">
          <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>
            {t.cancel}
          </Button>
          <Button type="submit" disabled={busy || message.trim() === "" || (target === "branch" && newBranch.trim() === "")}>
            {busy ? t.saving : target === "direct" ? t.commitDirect : t.createBranch}
          </Button>
        </div>
      </form>
    </dialog>
  );
}
