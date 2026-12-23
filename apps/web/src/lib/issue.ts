import type { IssueTimelineItem } from "@tayyar/shared";
import { currentMessages } from "@/i18n/dictionaries";
import { ApiError, lookup, messageFor } from "./api";
import { repoApi } from "./repo";

/** Issues (Phase 11, ADR-058): paths, messages, timeline text and label colours. */

export const issuesHref = (fullName: string, query?: Record<string, string>) => {
  const q = query ? new URLSearchParams(Object.entries(query).filter(([, v]) => v !== "")).toString() : "";
  return `/${fullName}/issues${q ? `?${q}` : ""}`;
};
export const issueHref = (fullName: string, number: number) => `/${fullName}/issues/${number}`;
export const newIssueHref = (fullName: string) => `/${fullName}/issues/new`;
export const labelsHref = (fullName: string) => `/${fullName}/labels`;
export const issuesApi = (fullName: string) => `${repoApi(fullName)}/issues`;
export const issueApi = (fullName: string, number: number) => `${issuesApi(fullName)}/${number}`;
export const labelsApi = (fullName: string) => `${repoApi(fullName)}/labels`;

export function issueMessage(error: unknown): string {
  if (error instanceof ApiError) {
    const own = lookup(currentMessages().errors.issue, error.code);
    if (own) {
      const names = (error.details.usernames ?? error.details.labels) as unknown;
      return Array.isArray(names) && names.length > 0 ? `${own} (${names.join(", ")})` : own;
    }
  }
  return messageFor(error);
}

/** 404 that means "this number is the other kind" (ADR-058 §2). */
export const redirectOf = (error: unknown): "pull" | "issue" | null => {
  if (!(error instanceof ApiError) || error.status !== 404) return null;
  const r = error.details.redirect;
  return r === "pull" || r === "issue" ? r : null;
};

type IssueEvent = Extract<IssueTimelineItem, { kind: "event" }>;
const text = (e: IssueEvent, key: string) => (typeof e.metadata[key] === "string" ? (e.metadata[key] as string) : "");
const num = (e: IssueEvent, key: string) => (typeof e.metadata[key] === "number" ? (e.metadata[key] as number) : 0);

/** One timeline line after the actor's name; values are rendered as text by the caller. */
export function issueEventText(e: IssueEvent): string {
  const t = currentMessages().ui.issueEvents;
  switch (e.type) {
    case "closed":
      return text(e, "reason") === "not_planned" ? t.closedNotPlanned : t.closedCompleted;
    case "reopened":
      return t.reopened;
    case "title_changed":
      return t.titleChanged(text(e, "from"), text(e, "to"));
    case "labeled":
      return t.labeled;
    case "unlabeled":
      return t.unlabeled;
    case "assigned":
      return t.assigned(text(e, "user"));
    case "unassigned":
      return t.unassigned(text(e, "user"));
    case "referenced":
      return t.referenced(num(e, "pull"));
    case "closed_by_pull_request":
      return t.closedByPullRequest(num(e, "pull"));
  }
}
