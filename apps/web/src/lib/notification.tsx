import type { Notification } from "@tayyar/shared";
import type { ReactNode } from "react";
import { CheckCircleIcon, CheckIcon, CommentIcon, EyeIcon, IssueOpenedIcon, MentionIcon, MergeIcon, PersonIcon, PullRequestClosedIcon, ShieldIcon, XIcon } from "@/components/icons";
import { pullHref } from "@/lib/pull";

/** The icon of each notification type (notifications page and home page). */
export const NOTIFICATION_ICONS: Record<Notification["type"], ReactNode> = {
  "pull_request.review_requested": <EyeIcon />,
  "pull_request.commented": <CommentIcon />,
  "pull_request.merged": <MergeIcon className="text-done" />,
  "pull_request.closed": <PullRequestClosedIcon className="text-danger" />,
  "pull_request.approved": <CheckIcon className="text-success" />,
  "pull_request.changes_requested": <CommentIcon className="text-danger" />,
  "pull_request.reviewed": <EyeIcon />,
  "pull_request.mentioned": <MentionIcon className="text-accent" />,
  "issue.assigned": <PersonIcon />,
  "issue.commented": <CommentIcon />,
  "issue.closed": <CheckCircleIcon className="text-done" />,
  "issue.reopened": <IssueOpenedIcon className="text-success" />,
  "issue.mentioned": <MentionIcon className="text-accent" />,
  "ci.run_failed": <XIcon className="text-danger" />,
  "repository.security_alert": <ShieldIcon className="text-danger" />,
};

/** Where a notification leads: the pull request, the issue, the CI run or the security tab. */
export const notificationHref = (n: Notification) =>
  n.subject.kind === "security"
    ? `/${n.repository}/security`
    : n.subject.kind === "ci_run"
    ? `/${n.repository}/ci/runs/${n.subject.number}`
    : n.subject.kind === "issue"
      ? `/${n.repository}/issues/${n.subject.number}`
      : pullHref(n.repository, n.subject.number);
