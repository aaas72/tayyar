"use client";

import type { RepoPathsResponse, Repository } from "@tayyar/shared";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { FileIcon } from "@/components/icons";
import { Button } from "@/components/ui";
import { useMessages } from "@/i18n";
import { api } from "@/lib/api";
import { blobHref } from "@/lib/repo";
import { findFiles, pathsApi } from "@/lib/search";

/**
 * Go to file (ADR-068 §8): a button and the `t` key open a dialog that
 * filters every path of the shown branch or tag as you type (letters in
 * order; file names first). Works on any ref, independent of the index.
 */
export function FileFinder({ repo, refName }: { repo: Repository; refName: string }) {
  const t = useMessages().ui.fileFinder;
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [active, setActive] = useState(0);
  const [paths, setPaths] = useState<{ key: string; list: string[]; truncated: boolean } | { key: string; error: true } | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  const key = `${repo.fullName}@${refName}`;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "t" || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target;
      if (target instanceof Element && target.closest("input, textarea, select, [contenteditable=''], [contenteditable='true'], dialog[open]")) return;
      e.preventDefault();
      setOpen(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (open && !d.open) {
      // jsdom has no showModal; the attribute is the non-modal fallback.
      if (typeof d.showModal === "function") d.showModal();
      else d.setAttribute("open", "");
    } else if (!open && d.open) {
      if (typeof d.close === "function") d.close();
      else d.removeAttribute("open");
    }
  }, [open]);

  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    const onClose = () => setOpen(false);
    d.addEventListener("close", onClose);
    return () => d.removeEventListener("close", onClose);
  }, []);

  useEffect(() => {
    if (!open || paths?.key === key) return;
    let live = true;
    api<RepoPathsResponse>(pathsApi(repo.fullName, refName)).then(
      (r) => live && setPaths({ key, list: r.paths, truncated: r.truncated }),
      () => live && setPaths({ key, error: true }),
    );
    return () => {
      live = false;
    };
  }, [open, key, paths?.key, repo.fullName, refName]);

  const ready = paths?.key === key && "list" in paths ? paths : null;
  const matches = ready ? findFiles(ready.list, text) : [];
  const go = (path: string) => {
    setOpen(false);
    setText("");
    router.push(blobHref(repo.fullName, refName, path));
  };

  return (
    <>
      <Button type="button" size="sm" variant="secondary" onClick={() => setOpen(true)} title={t.openTitle}>
        {t.open}
      </Button>
      <dialog ref={dialog} aria-labelledby={`${id}-title`} className="m-auto mt-24 w-full max-w-xl rounded-lg border border-line bg-canvas p-0 text-fg shadow-xl backdrop:bg-black/40">
        <h2 id={`${id}-title`} className="sr-only">
          {t.open}
        </h2>
        <div className="border-b border-line p-3">
          <input
            autoFocus
            type="text"
            role="combobox"
            aria-label={t.fileName}
            aria-expanded={matches.length > 0}
            aria-controls={`${id}-list`}
            aria-activedescendant={matches.length > 0 ? `${id}-${active}` : undefined}
            placeholder={t.placeholder(refName)}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setActive(0);
            }}
            onKeyDown={(e) => {
              if (matches.length === 0) return;
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActive((a) => (a + 1) % matches.length);
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActive((a) => (a - 1 + matches.length) % matches.length);
              } else if (e.key === "Enter") {
                e.preventDefault();
                go(matches[Math.min(active, matches.length - 1)]!);
              }
            }}
            className="h-9 w-full rounded-md border border-line bg-canvas px-3 text-sm text-fg placeholder:text-muted focus:border-accent-emphasis focus:outline-none focus:ring-2 focus:ring-accent-emphasis/30"
          />
        </div>
        {paths?.key === key && "error" in paths ? (
          <p className="px-4 py-3 text-sm text-danger">{t.loadFailed}</p>
        ) : !ready ? (
          <p className="px-4 py-3 text-sm text-muted">{t.loading}</p>
        ) : matches.length === 0 ? (
          <p className="px-4 py-3 text-sm text-muted">{t.noMatch}</p>
        ) : (
          <ul id={`${id}-list`} role="listbox" aria-label={t.files} className="max-h-96 overflow-y-auto py-1 text-sm">
            {matches.map((path, i) => (
              <li
                key={path}
                id={`${id}-${i}`}
                role="option"
                aria-selected={i === active}
                onMouseEnter={() => setActive(i)}
                onClick={() => go(path)}
                className={`flex cursor-pointer items-center gap-2 px-4 py-1.5 font-mono text-xs ${i === active ? "bg-accent-emphasis text-on-emphasis" : "text-fg"}`}
              >
                <FileIcon className={i === active ? "" : "text-muted"} />
                <span className="truncate">{path}</span>
              </li>
            ))}
          </ul>
        )}
        {ready?.truncated && <p className="border-t border-line px-4 py-2 text-xs text-muted">{t.truncated}</p>}
      </dialog>
    </>
  );
}
