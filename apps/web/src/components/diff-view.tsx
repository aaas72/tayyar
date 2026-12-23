"use client";

import type { Diff, DiffFile, DiffLine } from "@tayyar/shared";
import { DIFF_LIMITS } from "@tayyar/shared";
import { useState, type ReactNode } from "react";
import { ChevronDownIcon, ChevronRightIcon, FileIcon, PlusIcon } from "@/components/icons";
import { Alert, Label } from "@/components/ui";
import { useLocale, useMessages } from "@/i18n";

const TONE: Record<DiffFile["status"], "success" | "danger" | "accent" | "neutral" | "attention"> = {
  added: "success",
  deleted: "danger",
  modified: "neutral",
  renamed: "accent",
  copied: "accent",
  type_changed: "attention",
};

/** Why a file's changes are not shown, in the current language. */
function CollapsedLabel({ reason }: { reason: NonNullable<DiffFile["collapsed"]> }) {
  const t = useMessages().ui.diff;
  const { tag } = useLocale();
  return <>{reason === "binary" ? t.binary : reason === "too_many_lines" ? t.tooManyLines(DIFF_LIMITS.lines.toLocaleString(tag)) : t.tooLarge}</>;
}

const fileName = (f: DiffFile) => f.newPath ?? f.oldPath ?? "";
const displayName = (f: DiffFile) => (f.status === "renamed" || f.status === "copied" ? `${f.oldPath} → ${f.newPath}` : fileName(f));
const anchor = (i: number) => `diff-${i}`;

/** Five blocks showing the add/delete ratio (decorative; the numbers carry the meaning). */
function DiffStat({ additions, deletions }: { additions: number; deletions: number }) {
  const total = additions + deletions;
  const adds = total === 0 ? 0 : Math.round((additions / total) * 5);
  const dels = total === 0 ? 0 : Math.min(5 - adds, Math.round((deletions / total) * 5));
  return (
    <span className="flex items-center gap-1.5 font-mono text-xs">
      <span className="text-success">+{additions}</span>
      <span className="text-danger">−{deletions}</span>
      <span className="flex gap-px" aria-hidden>
        {Array.from({ length: 5 }, (_, i) => (
          <span key={i} className={`size-2 rounded-[1px] ${i < adds ? "bg-success-emphasis" : i < adds + dels ? "bg-danger-emphasis" : "bg-inset"}`} />
        ))}
      </span>
    </span>
  );
}

/** Where a "+" was pressed: its hunk, and whether Shift was held (extend a selection to a range, ADR-072 §1). */
export interface CommentClick {
  hunk: number;
  extend: boolean;
}

/** Hooks for line comments (ADR-043 §10): a "+" on lines and rows under them. */
export interface DiffLineSlots {
  /** whether the line takes a "+" button */
  commentable?: (file: DiffFile, line: DiffLine) => boolean;
  onComment?: (file: DiffFile, line: DiffLine, click: CommentClick) => void;
  /** lines of the range being commented on, highlighted */
  selected?: (file: DiffFile, line: DiffLine) => boolean;
  /** rendered in a full-width row under the line (threads, drafts, a form); null = nothing */
  below?: (file: DiffFile, line: DiffLine) => ReactNode;
  /** rendered at the end of a file's header (its code owners, ADR-073 §9) */
  fileExtra?: (file: DiffFile) => ReactNode;
}

/**
 * Diff of a commit, compare or pull request (ADR-040 §12). Everything is
 * rendered as React text: file names, code and markers are never parsed as
 * HTML.
 */
export function DiffView({ diff, slots }: { diff: Diff; slots?: DiffLineSlots }) {
  const t = useMessages().ui.diff;
  if (diff.fileCount === 0) return <p className="text-sm text-muted">{t.noChanges}</p>;
  const [beforeCount, afterCount] = t.filesChanged.split("{files}");
  return (
    <div className="flex flex-col gap-4" data-testid="diff">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <p>
          {beforeCount}
          <span className="font-semibold">{t.fileCount(diff.fileCount)}</span>
          {afterCount}
        </p>
        <DiffStat additions={diff.additions} deletions={diff.deletions} />
      </div>
      {diff.truncated && <Alert kind="warning">{t.truncated(diff.files.length)}</Alert>}
      <ul className="divide-y divide-line-muted overflow-hidden rounded-md border border-line bg-canvas text-xs" aria-label={t.changedFiles}>
        {diff.files.map((f, i) => (
          <li key={i} className="flex items-center gap-2 px-3 py-1.5 hover:bg-subtle">
            <FileIcon size={14} className="text-muted" />
            <a href={`#${anchor(i)}`} className="min-w-0 flex-1 truncate font-mono hover:text-accent hover:underline">
              {displayName(f)}
            </a>
            <DiffStat additions={f.additions} deletions={f.deletions} />
          </li>
        ))}
      </ul>
      {diff.files.map((f, i) => (
        <DiffFileView key={i} file={f} id={anchor(i)} slots={slots} />
      ))}
    </div>
  );
}

function DiffFileView({ file, id, slots }: { file: DiffFile; id: string; slots?: DiffLineSlots }) {
  const t = useMessages().ui.diff;
  const [open, setOpen] = useState(true);
  const modeChanged = file.oldMode !== file.newMode && file.status !== "added" && file.status !== "deleted";
  return (
    <section id={id} className="scroll-mt-4 overflow-hidden rounded-md border border-line bg-canvas" aria-label={fileName(file)}>
      <header className={`sticky top-0 z-10 flex flex-wrap items-center gap-2 bg-subtle px-3 py-2 text-xs ${open ? "border-b border-line" : ""}`}>
        <button
          type="button"
          className="rounded p-0.5 text-muted hover:bg-inset hover:text-fg"
          aria-expanded={open}
          aria-label={open ? t.collapse : t.expand}
          onClick={() => setOpen(!open)}
        >
          {open ? <ChevronDownIcon /> : <ChevronRightIcon />}
        </button>
        <DiffStat additions={file.additions} deletions={file.deletions} />
        <span className="min-w-0 truncate font-mono font-semibold">{displayName(file)}</span>
        <Label tone={TONE[file.status]}>{t.status[file.status]}</Label>
        {file.similarity !== null && file.similarity < 100 && <span className="text-muted">{t.similar(file.similarity)}</span>}
        {modeChanged && (
          <span className="font-mono text-muted">
            {file.oldMode} → {file.newMode}
          </span>
        )}
        {slots?.fileExtra?.(file)}
      </header>
      {!open ? null : file.collapsed ? (
        <p className="px-4 py-3 text-sm text-muted">
          <CollapsedLabel reason={file.collapsed} />
        </p>
      ) : file.hunks.length === 0 ? (
        <p className="px-4 py-3 text-sm text-muted">{t.unchanged}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse font-mono text-xs leading-5">
            {file.hunks.map((hunk, h) => (
              <tbody key={h}>
                <tr className="bg-accent-subtle text-muted">
                  <td colSpan={2} className="select-none px-2 py-1 text-center">
                    ⋯
                  </td>
                  <td className="px-3 py-1">{hunk.header}</td>
                </tr>
                {hunk.lines.map((line, l) => (
                  <Line key={l} file={file} hunk={h} line={line} slots={slots} />
                ))}
              </tbody>
            ))}
          </table>
        </div>
      )}
    </section>
  );
}

function Line({ file, hunk, line, slots }: { file: DiffFile; hunk: number; line: DiffLine; slots?: DiffLineSlots }) {
  const below = slots?.below?.(file, line) ?? null;
  return (
    <>
      <CodeLine file={file} hunk={hunk} line={line} slots={slots} />
      {below !== null && (
        <tr>
          <td colSpan={3} className="border-y border-line bg-canvas px-3 py-2 font-sans text-sm whitespace-normal">
            {below}
          </td>
        </tr>
      )}
    </>
  );
}

function CodeLine({ file, hunk, line, slots }: { file: DiffFile; hunk: number; line: DiffLine; slots?: DiffLineSlots }) {
  const t = useMessages().ui.diff;
  if (line.kind === "no-newline") {
    return (
      <tr>
        <td colSpan={2} />
        <td className="px-3 italic text-muted">{line.text}</td>
      </tr>
    );
  }
  const selected = slots?.selected?.(file, line) ?? false;
  const row = selected ? "bg-attention-subtle" : line.kind === "add" ? "bg-success-subtle" : line.kind === "delete" ? "bg-danger-subtle" : "";
  const gutter = line.kind === "add" ? "bg-success-emphasis/15" : line.kind === "delete" ? "bg-danger-emphasis/15" : "";
  const marker = line.kind === "add" ? "+" : line.kind === "delete" ? "−" : " ";
  const commentable = !!slots?.onComment && (slots.commentable?.(file, line) ?? true);
  const number = line.kind === "delete" ? line.oldLine : line.newLine;
  return (
    <tr className={`group ${row}`} data-kind={line.kind} data-selected={selected || undefined}>
      <td className={`relative w-12 min-w-12 select-none px-2 text-right align-top text-muted ${gutter}`}>
        {commentable && (
          <button
            type="button"
            aria-label={t.addComment(fileName(file), line.kind === "delete", number ?? 0)}
            title={t.addCommentTitle}
            className="absolute top-0 -left-0.5 flex size-5 items-center justify-center rounded bg-accent-emphasis text-on-emphasis opacity-0 group-hover:opacity-100 focus:opacity-100"
            onClick={(e) => slots!.onComment!(file, line, { hunk, extend: e.shiftKey })}
            onKeyDown={(e) => {
              // Shift+Enter from the keyboard: a keyboard click may not carry the modifier
              if (e.key === "Enter" && e.shiftKey) {
                e.preventDefault();
                slots!.onComment!(file, line, { hunk, extend: true });
              }
            }}
          >
            <PlusIcon size={12} />
          </button>
        )}
        {line.oldLine ?? ""}
      </td>
      <td className={`w-12 min-w-12 select-none px-2 text-right align-top text-muted ${gutter}`}>{line.newLine ?? ""}</td>
      <td className="whitespace-pre px-3">
        <span className="mr-1 inline-block w-3 select-none text-muted" aria-hidden>
          {marker}
        </span>
        {line.text}
      </td>
    </tr>
  );
}
