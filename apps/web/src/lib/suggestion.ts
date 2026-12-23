import type { DiffFile, DiffSide, PullThread } from "@tayyar/shared";
import { currentMessages } from "@/i18n/dictionaries";

/**
 * Code suggestions in the browser (ADR-072 §2, §6). The block format and
 * where a comment's block is come from @tayyar/shared, as for the API.
 */

/** A ```suggestion block holding `lines`; the fence is longer than any backtick run inside. */
export function suggestionBlock(lines: readonly string[]): string {
  const longest = Math.max(2, ...lines.map((l) => Math.max(0, ...[...l.matchAll(/`+/g)].map((m) => m[0].length))));
  const fence = "`".repeat(longest + 1);
  return [`${fence}suggestion`, ...lines, fence].join("\n");
}

/** The text of lines `start`–`end` on one side of a diff file, in one hunk; null when not all are there. */
export function diffLines(file: DiffFile, side: DiffSide, start: number, end: number): string[] | null {
  for (const hunk of file.hunks) {
    const out: string[] = [];
    for (const l of hunk.lines) {
      const n = side === "new" ? (l.kind === "delete" ? null : l.newLine) : l.kind === "add" ? null : l.oldLine;
      if (n !== null && n !== undefined && n >= start && n <= end) out.push(l.text);
    }
    if (out.length === end - start + 1) return out;
  }
  return null;
}

/**
 * The lines a thread was written on, from its stored snippet (the range is
 * at its end): what a suggestion replaces, shown as the "−" side.
 */
export function threadLines(thread: Pick<PullThread, "diffHunk" | "side" | "originalLine" | "originalStartLine">): string[] {
  const keep = thread.side === "new" ? ["+", " "] : ["-", " "];
  const lines = thread.diffHunk
    .split("\n")
    .filter((l) => keep.includes(l[0] ?? ""))
    .map((l) => l.slice(1));
  const count = thread.originalLine - (thread.originalStartLine ?? thread.originalLine) + 1;
  return lines.slice(-count);
}

/** "12. satır" or "12–14. satırlar" (in the current language). */
export function lineRangeText(start: number | null | undefined, end: number): string {
  const t = currentMessages().ui.suggestion;
  return start && start !== end ? t.lines(start, end) : t.line(end);
}
