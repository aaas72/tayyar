import type { Diff, DiffFile, DiffLine, EditContext, Repository } from "@tayyar/shared";
import { currentMessages } from "@/i18n/dictionaries";
import { ApiError, messageFor } from "@/lib/api";
import { localizedRecord } from "@/lib/localized";
import { formatBytes, repoApi } from "@/lib/repo";

/**
 * Browser file editing and upload (Phase 16, ADR-067): page addresses,
 * the API calls, the editor's line diff and the commit error messages.
 * The API decides everything; these only mirror it for the screen.
 */

const encodePath = (value: string) => value.split("/").filter(Boolean).map(encodeURIComponent).join("/");
const tail = (...parts: string[]) => parts.map(encodePath).filter(Boolean).join("/");

export const editHref = (fullName: string, ref: string, path: string) => `/${fullName}/edit/${tail(ref, path)}`;
export const newFileHref = (fullName: string, ref: string, dir = "") => `/${fullName}/new/${tail(ref, dir)}`;
export const uploadHref = (fullName: string, ref: string, dir = "") => `/${fullName}/upload/${tail(ref, dir)}`;
export const editContextApi = (fullName: string, ref: string, path = "") => `${repoApi(fullName)}/edit-context?${new URLSearchParams({ ref, path })}`;
export const commitsApi = (fullName: string) => `${repoApi(fullName)}/commits`;

/** The repository allows commits from the caller at all (the branch and its protection come from edit-context). */
export const canWrite = (repo: Repository) => repo.access.permissions.includes("repository.push") && !repo.isArchived;

export const NOT_EDITABLE: Readonly<Record<NonNullable<NonNullable<EditContext["file"]>["reason"]>, string>> = localizedRecord((m) => m.ui.edit.notEditable);

export interface SecretFindingView {
  path: string;
  line: number;
  label: string;
  preview: string;
}

/** A commit refusal for the dialog: one sentence, and the paths or findings when there are any. */
export function commitError(err: unknown): { message: string; paths?: string[]; findings?: SecretFindingView[]; more?: number } {
  if (!(err instanceof ApiError)) return { message: messageFor(err) };
  const t = currentMessages().errors.commit;
  const d = err.details;
  const at = typeof d.path === "string" ? `: ${d.path}` : "";
  switch (err.code) {
    case "file_changed":
      return { message: t.fileChanged, paths: Array.isArray(d.paths) ? (d.paths as string[]) : [] };
    case "branch_protected":
      return {
        message:
          d.reason === "pull_request_required"
            ? t.protectedPullRequest
            : d.reason === "push_role"
              ? t.protectedPushRole
              : d.reason === "creation"
                ? t.protectedCreation
                : t.protectedOther,
      };
    case "secret_detected":
      return {
        message: t.secretDetected,
        findings: Array.isArray(d.findings) ? (d.findings as SecretFindingView[]) : [],
        more: typeof d.more === "number" ? d.more : 0,
      };
    case "too_large":
      return { message: d.limit === "files" ? t.tooManyFiles : d.limit === "file" ? t.fileTooLarge(at) : t.totalTooLarge };
    case "path_exists":
      return { message: t.pathExists(at) };
    case "path_conflict":
      return { message: t.pathConflict(at) };
    case "path_not_found":
      return { message: t.pathNotFound(at) };
    case "unsupported_entry":
      return { message: t.unsupportedEntry(at) };
    case "no_changes":
      return { message: t.noChanges };
    case "branch_exists":
      return { message: t.branchExists };
    case "branch_not_found":
      return { message: t.branchNotFound };
    case "invalid_content":
      return { message: t.invalidContent };
    case "repository_archived":
      return { message: t.repositoryArchived };
    case "write_freeze":
      return { message: t.writeFreeze };
    case "storage_full":
      return { message: t.storageFull };
    case "secret_scan_failed":
      return { message: t.secretScanFailed };
    case "validation_failed":
      return { message: t.validationFailed };
    default:
      return { message: messageFor(err) };
  }
}

export const limitsText = (limits: EditContext["limits"]) => currentMessages().ui.edit.limits(formatBytes(limits.fileBytes), formatBytes(limits.totalBytes), limits.files);

/** File bytes as base64, for the upload body. */
export async function toBase64(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(binary);
}

// --- line diff (the "Changes" tab) -----------------------------------------------

const CONTEXT = 3;
/** Past this many cells of the middle part the diff is "all removed, all added". */
const MAX_CELLS = 4_000_000;

const splitLines = (text: string) => (text === "" ? [] : (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n"));

type Op = { kind: "context" | "add" | "delete"; text: string };

/** Line operations: common prefix and suffix, then a longest-common-subsequence of the middle. */
function lineOps(a: string[], b: string[]): Op[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const ops: Op[] = a.slice(0, start).map((text) => ({ kind: "context", text }));
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const n = midA.length;
  const m = midB.length;
  if (n * m > MAX_CELLS) {
    ops.push(...midA.map((text): Op => ({ kind: "delete", text })), ...midB.map((text): Op => ({ kind: "add", text })));
  } else {
    // lcs[i][j]: common lines of midA[i..] and midB[j..]
    const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i]![j] = midA[i] === midB[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && midA[i] === midB[j]) {
        ops.push({ kind: "context", text: midA[i]! });
        i++;
        j++;
      } else if (i < n && (j === m || lcs[i + 1]![j]! >= lcs[i]![j + 1]!)) {
        // deletions before additions, as git shows them
        ops.push({ kind: "delete", text: midA[i]! });
        i++;
      } else {
        ops.push({ kind: "add", text: midB[j]! });
        j++;
      }
    }
  }
  ops.push(...a.slice(endA).map((text): Op => ({ kind: "context", text })));
  return ops;
}

/** The change of one file as the diff view shows it (old/new null = added/deleted). */
export function lineDiff(oldPath: string | null, newPath: string | null, before: string, after: string): Diff {
  const ops = lineOps(splitLines(before), splitLines(after));
  let oldLine = 1;
  let newLine = 1;
  const lines: DiffLine[] = ops.map((op) => {
    const line: DiffLine = { kind: op.kind, oldLine: op.kind === "add" ? null : oldLine, newLine: op.kind === "delete" ? null : newLine, text: op.text };
    if (op.kind !== "add") oldLine++;
    if (op.kind !== "delete") newLine++;
    return line;
  });
  // hunks: changed lines with CONTEXT lines around them
  const keep = lines.map(() => false);
  lines.forEach((l, i) => {
    if (l.kind === "context") return;
    for (let k = Math.max(0, i - CONTEXT); k <= Math.min(lines.length - 1, i + CONTEXT); k++) keep[k] = true;
  });
  const hunks: DiffFile["hunks"] = [];
  let current: DiffLine[] = [];
  const close = () => {
    if (current.length === 0) return;
    const first = current[0]!;
    const oldStart = first.oldLine ?? current.find((l) => l.oldLine !== null)?.oldLine ?? 0;
    const newStart = first.newLine ?? current.find((l) => l.newLine !== null)?.newLine ?? 0;
    const oldCount = current.filter((l) => l.kind !== "add").length;
    const newCount = current.filter((l) => l.kind !== "delete").length;
    hunks.push({ header: `@@ -${oldCount ? oldStart : 0},${oldCount} +${newCount ? newStart : 0},${newCount} @@`, lines: current });
    current = [];
  };
  lines.forEach((l, i) => {
    if (keep[i]) current.push(l);
    else close();
  });
  close();
  const additions = lines.filter((l) => l.kind === "add").length;
  const deletions = lines.filter((l) => l.kind === "delete").length;
  const status: DiffFile["status"] = oldPath === null ? "added" : newPath === null ? "deleted" : oldPath !== newPath ? "renamed" : "modified";
  const file: DiffFile = {
    status,
    oldPath,
    newPath,
    oldMode: "100644",
    newMode: "100644",
    similarity: null,
    additions,
    deletions,
    binary: false,
    hunks,
    collapsed: null,
  };
  return { files: [file], fileCount: 1, additions, deletions, truncated: false };
}
