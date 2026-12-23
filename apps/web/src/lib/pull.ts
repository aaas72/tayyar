import type { DiffFile, DiffLine, DiffSide, NotificationType, PullEvent, PullRequest, PullReview } from "@tayyar/shared";
import type { PullState } from "@/components/ui";
import { currentMessages } from "@/i18n/dictionaries";
import { ApiError, lookup, messageFor } from "./api";
import { localizedRecord } from "./localized";
import { repoApi, shortOid } from "./repo";

export const pullsHref = (fullName: string, state: "open" | "closed" = "open") => `/${fullName}/pulls${state === "closed" ? "?state=closed" : ""}`;
export const pullHref = (fullName: string, number: number, tab?: "commits" | "files") => `/${fullName}/pull/${number}${tab ? `/${tab}` : ""}`;
export const pullsApi = (fullName: string) => `${repoApi(fullName)}/pulls`;
export const pullApi = (fullName: string, number: number) => `${pullsApi(fullName)}/${number}`;
/** Branch API path; each segment encoded on its own ("feature/x" stays two segments). */
export const branchApi = (fullName: string, name: string) => `${repoApi(fullName)}/branches/${name.split("/").map(encodeURIComponent).join("/")}`;

/** Label state: open drafts show as drafts. */
export const pullState = (pr: Pick<PullRequest, "state" | "isDraft">): PullState => (pr.state === "open" && pr.isDraft ? "draft" : pr.state);

/**
 * Pull request error codes. Some share a code with other screens but mean
 * something else here (target_not_found: the target branch, not a transfer
 * target), so these take precedence over messageFor().
 */
export function pullMessage(error: unknown): string {
  return (error instanceof ApiError && lookup(currentMessages().errors.pull, error.code)) || messageFor(error);
}

const meta = (e: PullEvent, key: string) => (typeof e.metadata[key] === "string" ? (e.metadata[key] as string) : "");

/** One timeline line after the actor's name. Values are rendered as text by the caller. */
export function eventText(e: PullEvent): string {
  const t = currentMessages().ui.pullEvents;
  switch (e.type) {
    case "opened":
      return t.opened;
    case "pushed":
      return e.metadata.forced === true ? t.forcePushed(shortOid(meta(e, "before")), shortOid(meta(e, "after"))) : t.pushed(shortOid(meta(e, "after")));
    case "title_changed":
      return t.titleChanged(meta(e, "from"), meta(e, "to"));
    case "ready_for_review":
      return t.readyForReview;
    case "converted_to_draft":
      return t.convertedToDraft;
    case "review_requested":
      return t.reviewRequested(meta(e, "reviewer"));
    case "review_request_removed":
      return t.reviewRequestRemoved(meta(e, "reviewer"));
    case "closed":
      return t.closed;
    case "reopened":
      return t.reopened;
    case "merged": {
      const via = meta(e, "via");
      if (via === "push") return t.mergedByPush(shortOid(meta(e, "head")));
      if (via === "contained") return t.mergedContained;
      return t.merged(meta(e, "method") === "squash", shortOid(meta(e, "commit")));
    }
    case "branch_deleted":
      return t.branchDeleted(meta(e, "role") === "target", meta(e, "branch"));
    case "branch_restored":
      return t.branchRestored(meta(e, "role") === "target", meta(e, "branch"));
    case "review_dismissed": {
      const changes = meta(e, "state") === "changes_requested";
      if (meta(e, "reason") === "stale") return t.reviewDismissedStale(meta(e, "reviewer"), changes);
      return t.reviewDismissed(meta(e, "reviewer"), changes, meta(e, "reason"));
    }
    case "suggestions_applied": {
      const count = typeof e.metadata.count === "number" ? e.metadata.count : 1;
      return t.suggestionsApplied(count, shortOid(meta(e, "commit")));
    }
    case "code_owners_requested": {
      const names = Array.isArray(e.metadata.reviewers) ? e.metadata.reviewers.filter((n): n is string => typeof n === "string") : [];
      return t.codeOwnersRequested(names.join(", "));
    }
  }
}

/** After the actor's name in a notification; read at render in the current language. */
export const NOTIFICATION_TEXT: Readonly<Record<NotificationType, string>> = localizedRecord((m) => m.ui.notifications);

/** Where a diff line can be commented (ADR-043 §10): removed lines on the old side, the rest on the new. */
export type LineAnchor = { path: string; side: DiffSide; line: number };
export function lineAnchor(file: DiffFile, line: DiffLine): LineAnchor | null {
  if (line.kind === "delete") return file.oldPath && line.oldLine ? { path: file.oldPath, side: "old", line: line.oldLine } : null;
  if (line.kind === "add" || line.kind === "context") return file.newPath && line.newLine ? { path: file.newPath, side: "new", line: line.newLine } : null;
  return null;
}
export const anchorKey = (a: LineAnchor) => `${a.side}:${a.line}:${a.path}`;
/** Keys a diff line answers to: its anchor and, for context lines, the old side too. */
export function lineKeys(file: DiffFile, line: DiffLine): string[] {
  const keys: string[] = [];
  const a = lineAnchor(file, line);
  if (a) keys.push(anchorKey(a));
  if (line.kind === "context" && file.oldPath && line.oldLine) keys.push(anchorKey({ path: file.oldPath, side: "old", line: line.oldLine }));
  return keys;
}

export const REVIEW_STATE_TEXT: Readonly<Record<PullReview["state"], string>> = localizedRecord((m) => m.ui.reviewState);
