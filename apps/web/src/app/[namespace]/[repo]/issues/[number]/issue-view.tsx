"use client";

import type { IssueComment, IssueDetail, IssueTimeline, IssueTimelineItem, LabelList, Repository } from "@tayyar/shared";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import {
  CheckCircleIcon,
  CommentIcon,
  DotIcon,
  IssueOpenedIcon,
  IssueSkippedIcon,
  MergeIcon,
  PencilIcon,
  PeopleIcon,
  PersonIcon,
  PullRequestClosedIcon,
  PullRequestIcon,
  TagIcon,
  TrashIcon,
  XIcon,
} from "@/components/icons";
import { IssueLabel } from "@/components/issue-label";
import { Markdown } from "@/components/markdown";
import { Alert, Avatar, Box, Button, IconButton, Label, LinkButton, Menu, MenuHeading, RelativeTime, inputClass, menuItemClass } from "@/components/ui";
import { UserPicker } from "@/components/user-picker";
import { ApiError, api } from "@/lib/api";
import { issueApi, issueEventText, issueHref, issueMessage, issuesHref, labelsApi, labelsHref, newIssueHref, redirectOf } from "@/lib/issue";
import { pullHref } from "@/lib/pull";
import { RepoHeader } from "../../repo-header";
import { useRepo } from "../../use-repo";
import { MentionTextarea } from "@/components/mention-textarea";
import { useMessages } from "@/i18n";
import { fill } from "@/i18n/fill";

type Run = (action: () => Promise<unknown>) => Promise<boolean>;

function useAction(): { busy: boolean; error: string | null; run: Run } {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback<Run>(async (action) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      return true;
    } catch (err) {
      setError(issueMessage(err));
      return false;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, run };
}

/** `/<ns>/<repo>/issues/<n>`: conversation left, properties right (ADR-058 §12, layout X). */
export function IssueView() {
  const { info, repo, failure, reload } = useRepo();
  const params = useParams<{ number: string }>();
  const number = /^[1-9][0-9]{0,9}$/.test(params.number ?? "") ? Number(params.number) : null;
  const m = useMessages();

  if (!info) return null;
  if (failure) return <Alert>{failure}</Alert>;
  if (!repo) return null;
  if (number === null) return <Alert>{m.review.issue.invalidNumber}</Alert>;
  return (
    <>
      <RepoHeader repo={repo} active="issues" />
      <IssuePanel repo={repo} number={number} me={info.user.username} onChanged={reload} />
    </>
  );
}

/**
 * One issue: header, conversation and properties. The issue page shows the
 * properties in a column on the right; the split list (`compact`, layout C)
 * shows them in a strip above the conversation and links to the full page.
 */
export function IssuePanel({ repo, number, me, compact = false, onChanged }: { repo: Repository; number: number; me: string; compact?: boolean; onChanged?: () => void }) {
  const router = useRouter();
  const [issue, setIssue] = useState<IssueDetail | null>(null);
  const [timeline, setTimeline] = useState<IssueTimeline | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const fullName = repo.fullName;
  const m = useMessages();

  const load = useCallback(
    () =>
      Promise.all([api<IssueDetail>(issueApi(fullName, number)), api<IssueTimeline>(`${issueApi(fullName, number)}/timeline`)]).then(
        ([i, t]) => {
          setIssue(i);
          setTimeline(t);
          setFailure(null);
          setNotFound(false);
        },
        (err) => {
          // One number per repository: a pull request number opens its page (ADR-058 §2).
          if (redirectOf(err) === "pull") router.replace(pullHref(fullName, number));
          else {
            const missing = err instanceof ApiError && err.status === 404;
            setNotFound(missing);
            setFailure(missing ? null : issueMessage(err));
          }
        },
      ),
    [fullName, number, router],
  );
  useEffect(() => {
    void load();
  }, [load]);
  /** After a change: the issue, its timeline, and the list or the menu's open counter. */
  const refresh = useCallback(async () => {
    await load();
    onChanged?.();
  }, [load, onChanged]);
  const change = useCallback(
    (i: IssueDetail) => {
      setIssue(i);
      onChanged?.();
    },
    [onChanged],
  );

  if (notFound && !issue) return <Alert>{m.review.issue.notFound}</Alert>;
  if (failure && !issue) return <Alert>{failure}</Alert>;
  if (!issue || !timeline) return null;
  const base = issueApi(repo.fullName, issue.number);
  const properties = (
    <>
      <Assignees base={base} issue={issue} me={me} refresh={refresh} />
      <Labels repo={repo} base={base} issue={issue} refresh={refresh} />
      <LinkedPulls repo={repo} issue={issue} />
    </>
  );
  const conversation = (
    <div className="flex min-w-0 flex-col gap-4">
      <Description repo={repo} issue={issue} onSaved={refresh} />
      {timeline.truncated && <p className="text-xs text-muted">{m.review.common.olderEvents}</p>}
      <ol aria-label={m.review.common.timeline} className="flex flex-col gap-3">
        {timeline.items.map((item) => (
          <li key={item.id}>{item.kind === "comment" ? <CommentCard repo={repo} base={base} comment={item} onChanged={refresh} /> : <EventRow repo={repo} event={item} />}</li>
        ))}
      </ol>
      {issue.viewer.canComment ? (
        <CommentForm repo={repo} base={base} issue={issue} refresh={refresh} />
      ) : (
        (issue.viewer.canClose || issue.viewer.canReopen) && (
          <div className="flex flex-wrap items-center justify-end gap-2">
            <StateButtons base={base} issue={issue} refresh={refresh} />
          </div>
        )
      )}
    </div>
  );

  return (
    <>
      <IssueHeader repo={repo} issue={issue} onChange={change} compact={compact} />
      {compact ? (
        <>
          <aside aria-label={m.review.issue.details} className="grid gap-4 rounded-md border border-line bg-subtle/60 p-3 text-sm sm:grid-cols-3 [&>section]:border-0 [&>section]:pb-0">
            {properties}
          </aside>
          {conversation}
        </>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_16rem]">
          {conversation}
          <aside className="flex flex-col gap-4 text-sm" aria-label={m.review.issue.details}>
            {properties}
          </aside>
        </div>
      )}
    </>
  );
}

// --- header --------------------------------------------------------------------

function StatePill({ issue }: { issue: IssueDetail }) {
  const m = useMessages();
  const [cls, icon, text] =
    issue.state === "open"
      ? ["bg-success-emphasis", <IssueOpenedIcon key="i" />, m.review.common.open]
      : issue.closeReason === "not_planned"
        ? ["bg-neutral-emphasis", <IssueSkippedIcon key="i" />, m.review.issue.closedNotPlanned]
        : ["bg-done-emphasis", <CheckCircleIcon key="i" />, m.review.issue.closedCompleted];
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-sm font-medium text-on-emphasis ${cls}`} data-testid="issue-state">
      {icon}
      {text}
    </span>
  );
}

function IssueHeader({ repo, issue, onChange, compact }: { repo: Repository; issue: IssueDetail; onChange: (i: IssueDetail) => void; compact: boolean }) {
  const [editing, setEditing] = useState(false);
  const { busy, error, run } = useAction();
  const canCreate = repo.access.permissions.includes("issue.create") && !repo.isArchived;
  const m = useMessages();

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const title = String(new FormData(event.currentTarget).get("title") ?? "").trim();
    if (!title) return;
    if (await run(async () => onChange(await api<IssueDetail>(issueApi(repo.fullName, issue.number), { method: "PATCH", body: { title } })))) setEditing(false);
  }

  return (
    <section className="flex flex-col gap-2 border-b border-line pb-4">
      {editing ? (
        <form onSubmit={save} className="flex flex-wrap items-center gap-2" aria-label={m.review.common.editTitle}>
          <input name="title" defaultValue={issue.title} maxLength={256} required aria-label={m.review.common.title} className={`${inputClass} min-w-0 flex-1 text-lg`} />
          <Button type="submit" variant="secondary" disabled={busy}>
            {m.review.common.save}
          </Button>
          <Button type="button" variant="invisible" onClick={() => setEditing(false)}>
            {m.review.common.cancel}
          </Button>
        </form>
      ) : (
        <div className="flex items-start gap-2">
          {compact ? (
            <h2 className="min-w-0 flex-1 text-xl font-semibold break-words" data-testid="issue-title">
              {issue.title} <span className="font-light text-muted">#{issue.number}</span>
            </h2>
          ) : (
            <h1 className="min-w-0 flex-1 text-2xl break-words" data-testid="issue-title">
              {issue.title} <span className="font-light text-muted">#{issue.number}</span>
            </h1>
          )}
          {issue.viewer.canEdit && <IconButton label={m.review.common.editTitle} icon={<PencilIcon />} onClick={() => setEditing(true)} />}
          {compact ? (
            <LinkButton href={issueHref(repo.fullName, issue.number)} size="sm" variant="secondary">
              {m.review.issue.openFull}
            </LinkButton>
          ) : canCreate && (
            <LinkButton href={newIssueHref(repo.fullName)} size="sm">
              {m.review.issues.newIssue}
            </LinkButton>
          )}
        </div>
      )}
      {error && <Alert>{error}</Alert>}
      <div className="flex flex-wrap items-center gap-2 text-sm text-muted">
        <StatePill issue={issue} />
        <span>
          <strong className="text-fg">{issue.author.username}</strong> {m.review.common.opened} <RelativeTime value={issue.createdAt} /> · {m.review.issues.commentCount(issue.commentCount)}
          {issue.state === "closed" && issue.closedBy && (
            <>
              {" "}
              · <strong className="text-fg">{issue.closedBy.username}</strong> {m.review.issue.closedBy} {issue.closedAt && <RelativeTime value={issue.closedAt} />}
            </>
          )}
        </span>
      </div>
    </section>
  );
}

// --- conversation --------------------------------------------------------------

function Description({ repo, issue, onSaved }: { repo: Repository; issue: IssueDetail; onSaved: () => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const { busy, error, run } = useAction();
  const m = useMessages();

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = String(new FormData(event.currentTarget).get("body") ?? "");
    if (await run(() => api(issueApi(repo.fullName, issue.number), { method: "PATCH", body: { body } }))) {
      setEditing(false);
      await onSaved();
    }
  }

  return (
    <Box>
      <header className="flex items-center gap-2 border-b border-line bg-subtle px-4 py-2 text-sm">
        <Avatar name={issue.author.username} size={24} />
        <strong>{issue.author.username}</strong>
        <span className="text-muted">
          {m.review.common.opened} <RelativeTime value={issue.createdAt} />
        </span>
        <span className="flex-1" />
        {issue.viewer.canEdit && !editing && <IconButton size="sm" label={m.review.common.editDescription} icon={<PencilIcon />} onClick={() => setEditing(true)} />}
      </header>
      <div className="px-4 py-3">
        {editing ? (
          <form onSubmit={save} className="flex flex-col gap-2" aria-label={m.review.common.editDescription}>
            <MentionTextarea repo={repo.fullName} name="body" defaultValue={issue.body} rows={8} maxLength={65536} aria-label={m.review.common.description} className={`${inputClass} font-mono`} />
            {error && <Alert>{error}</Alert>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="invisible" onClick={() => setEditing(false)}>
                {m.review.common.cancel}
              </Button>
              <Button type="submit" disabled={busy}>
                {m.review.common.save}
              </Button>
            </div>
          </form>
        ) : issue.body.trim() ? (
          <div data-testid="issue-body">
            <Markdown refs={repo.fullName} mentions={issue.mentions}>{issue.body}</Markdown>
          </div>
        ) : (
          <p className="text-sm text-muted italic">{m.review.common.noDescription}</p>
        )}
      </div>
    </Box>
  );
}

type IssueEvent = Extract<IssueTimelineItem, { kind: "event" }>;
const EVENT_ICONS: Record<IssueEvent["type"], ReactNode> = {
  closed: <CheckCircleIcon className="text-done" />,
  reopened: <IssueOpenedIcon className="text-success" />,
  title_changed: <PencilIcon />,
  labeled: <TagIcon />,
  unlabeled: <TagIcon />,
  assigned: <PersonIcon />,
  unassigned: <PersonIcon />,
  referenced: <PullRequestIcon />,
  closed_by_pull_request: <MergeIcon className="text-done" />,
};

function EventRow({ repo, event }: { repo: Repository; event: IssueEvent }) {
  const label = event.type === "labeled" || event.type === "unlabeled" ? { name: String(event.metadata.label ?? ""), color: String(event.metadata.color ?? ""), description: "" } : null;
  const pull = typeof event.metadata.pull === "number" ? event.metadata.pull : null;
  const m = useMessages();
  const icon = event.type === "closed" && event.metadata.reason === "not_planned" ? <IssueSkippedIcon className="text-muted" /> : EVENT_ICONS[event.type] ?? <DotIcon />;
  return (
    <div className="flex items-center gap-2 px-2 text-sm text-muted" data-testid={`event-${event.type}`}>
      <span className="flex size-7 shrink-0 items-center justify-center rounded-full border border-line bg-subtle">{icon}</span>
      <span className="flex min-w-0 flex-wrap items-center gap-1 break-words">
        <strong className="text-fg">{event.actor?.username ?? "Tayyar"}</strong>
        {label && <IssueLabel label={label} />}
        {pull !== null && event.type === "referenced" ? (
          <span>
            {fill(m.review.issue.referenced, {
              pull: (
                <Link href={pullHref(repo.fullName, pull)} className="font-semibold text-fg hover:text-accent">
                  #{pull}
                </Link>
              ),
            })}
          </span>
        ) : pull !== null && event.type === "closed_by_pull_request" ? (
          <span>
            {fill(m.review.issue.closedByPull, {
              pull: (
                <Link href={pullHref(repo.fullName, pull)} className="font-semibold text-fg hover:text-accent">
                  #{pull}
                </Link>
              ),
            })}
          </span>
        ) : (
          <span>{issueEventText(event)}</span>
        )}
        <RelativeTime value={event.createdAt} />
      </span>
    </div>
  );
}

function CommentCard({ repo, base, comment, onChanged }: { repo: Repository; base: string; comment: IssueComment; onChanged: () => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const { busy, error, run } = useAction();
  const url = `${base}/comments/${comment.id}`;
  const m = useMessages();

  if (comment.deleted) {
    return (
      <div className="rounded-md border border-dashed border-line px-4 py-2 text-sm text-muted italic" data-testid="comment-deleted">
        {m.review.common.commentDeleted}
      </div>
    );
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = String(new FormData(event.currentTarget).get("body") ?? "");
    if (await run(() => api(url, { method: "PATCH", body: { body } }))) {
      setEditing(false);
      await onChanged();
    }
  }

  return (
    <Box data-testid="comment">
      <header className="flex flex-wrap items-center gap-2 border-b border-line bg-subtle px-4 py-2 text-sm">
        <Avatar name={comment.author.username} size={24} />
        <strong>{comment.author.username}</strong>
        <span className="text-muted">
          {m.review.common.commented} <RelativeTime value={comment.createdAt} />
          {comment.editedAt && m.review.common.edited}
        </span>
        <span className="flex-1" />
        {comment.viewer.canEdit && !editing && <IconButton size="sm" label={m.review.common.editComment} icon={<PencilIcon />} onClick={() => setEditing(true)} />}
        {comment.viewer.canDelete && !confirming && <IconButton size="sm" label={m.review.common.deleteComment} icon={<TrashIcon />} onClick={() => setConfirming(true)} />}
      </header>
      <div className="px-4 py-3">
        {editing ? (
          <form onSubmit={save} className="flex flex-col gap-2" aria-label={m.review.common.editComment}>
            <MentionTextarea repo={repo.fullName} name="body" defaultValue={comment.body} rows={5} required maxLength={65536} aria-label={m.review.common.comment} className={`${inputClass} font-mono`} />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="invisible" onClick={() => setEditing(false)}>
                {m.review.common.cancel}
              </Button>
              <Button type="submit" disabled={busy}>
                {m.review.common.save}
              </Button>
            </div>
          </form>
        ) : (
          <Markdown refs={repo.fullName} mentions={comment.mentions}>{comment.body}</Markdown>
        )}
        {confirming && (
          <div className="mt-3 flex flex-wrap items-center gap-2 rounded-md border border-danger/40 bg-danger-subtle px-3 py-2 text-sm">
            <span className="flex-1">{m.review.common.confirmDeleteComment}</span>
            <Button size="sm" variant="danger" disabled={busy} onClick={async () => {
                if (await run(() => api(url, { method: "DELETE" }))) await onChanged();
              }}>
              {m.review.common.delete}
            </Button>
            <Button size="sm" variant="invisible" onClick={() => setConfirming(false)}>
              {m.review.common.cancel}
            </Button>
          </div>
        )}
        {error && <Alert>{error}</Alert>}
      </div>
    </Box>
  );
}

/** Close (completed / not planned) and reopen; also used without the comment box. */
function StateButtons({ base, issue, refresh, comment, busy: outerBusy = false }: { base: string; issue: IssueDetail; refresh: () => Promise<void>; comment?: () => Promise<boolean>; busy?: boolean }) {
  const { busy, error, run } = useAction();
  const act = async (path: "close" | "reopen", closeReason?: "completed" | "not_planned") => {
    // A typed comment goes first, so it sits above the close event.
    if (comment && !(await comment())) return;
    if (await run(() => api(`${base}/${path}`, { method: "POST", body: closeReason ? { closeReason } : {} }))) await refresh();
  };
  const disabled = busy || outerBusy;
  const m = useMessages();
  const t = m.review.issue;
  return (
    <>
      {issue.viewer.canClose && (
        <span className="flex">
          <Button type="button" variant="secondary" disabled={disabled} onClick={() => act("close", "completed")} leading={<CheckCircleIcon className="text-done" />} className="rounded-r-none">
            {t.closeCompleted}
          </Button>
          <Menu label={t.closeOther} summary={<span className="px-2 py-1.5">▾</span>} summaryClassName="h-full rounded-l-none border border-l-0 border-line bg-subtle hover:bg-inset" width="w-64">
            <button type="button" className={menuItemClass} disabled={disabled} onClick={() => act("close", "completed")}>
              <CheckCircleIcon className="text-done" /> {t.closeCompleted}
            </button>
            <button type="button" className={menuItemClass} disabled={disabled} onClick={() => act("close", "not_planned")}>
              <IssueSkippedIcon /> {t.closeNotPlanned}
            </button>
          </Menu>
        </span>
      )}
      {issue.viewer.canReopen && (
        <Button type="button" variant="secondary" disabled={disabled} onClick={() => act("reopen")} leading={<IssueOpenedIcon className="text-success" />}>
          {m.review.common.reopen}
        </Button>
      )}
      {error && <Alert>{error}</Alert>}
    </>
  );
}

function CommentForm({ repo, base, issue, refresh }: { repo: Repository; base: string; issue: IssueDetail; refresh: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  const [body, setBody] = useState("");
  const m = useMessages();

  const post = async () => {
    if (!body.trim()) return true;
    const ok = await run(() => api(`${base}/comments`, { method: "POST", body: { body } }));
    if (ok) setBody("");
    return ok;
  };

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (body.trim() && (await post())) await refresh();
  }

  return (
    <form onSubmit={submit} aria-label={m.review.common.addComment} className="flex flex-col gap-2 rounded-md border border-line bg-canvas p-3">
      <label className="flex items-center gap-2 text-sm font-semibold">
        <CommentIcon /> {m.review.common.addComment}
      </label>
      <MentionTextarea repo={repo.fullName} value={body} onChange={(e) => setBody(e.target.value)} rows={5} maxLength={65536} aria-label={m.review.common.comment} placeholder={m.review.common.markdown} className={`${inputClass} font-mono`} />
      {error && <Alert>{error}</Alert>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <StateButtons base={base} issue={issue} refresh={refresh} comment={post} busy={busy} />
        <Button type="submit" disabled={busy || !body.trim()}>
          {m.review.common.submitComment}
        </Button>
      </div>
    </form>
  );
}

// --- side panel ----------------------------------------------------------------

function Assignees({ base, issue, me, refresh }: { base: string; issue: IssueDetail; me: string; refresh: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  const [adding, setAdding] = useState(false);
  const names = issue.assignees.map((a) => a.username);
  const canTriage = issue.viewer.canTriage;
  const m = useMessages();
  const t = m.review.issue;
  const put = (usernames: string[]) => run(() => api(`${base}/assignees`, { method: "PUT", body: { usernames } })).then((ok) => (ok ? refresh().then(() => true) : false));

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get("username") ?? "").trim().toLowerCase();
    if (!name || names.includes(name)) return;
    if (await put([...names, name])) setAdding(false);
  }

  return (
    <section aria-labelledby="assignees-heading" className="flex flex-col gap-2 border-b border-line pb-4">
      <div className="flex items-center justify-between">
        <h4 id="assignees-heading" className="flex items-center gap-1.5 text-xs font-semibold text-muted">
          <PeopleIcon size={14} /> {m.review.common.assignees}
        </h4>
        {canTriage && !adding && names.length < 10 && (
          <Button size="sm" variant="invisible" onClick={() => setAdding(true)}>
            {m.review.common.add}
          </Button>
        )}
      </div>
      {issue.assignees.length === 0 ? (
        <p className="text-xs text-muted">
          {t.nobodyAssigned}
          {canTriage && !names.includes(me) && (
            <>
              {" "}
              <button type="button" className="font-semibold text-accent hover:underline" disabled={busy} onClick={() => put([me])}>
                {t.assignSelf}
              </button>
            </>
          )}
        </p>
      ) : (
        <ul className="flex flex-col gap-1.5" aria-label={m.review.common.assignees}>
          {issue.assignees.map((a) => (
            <li key={a.username} className="flex items-center gap-2" data-testid={`assignee-${a.username}`}>
              <Avatar name={a.username} size={20} />
              <span className={`min-w-0 flex-1 truncate ${a.active ? "" : "text-muted line-through"}`}>{a.username}</span>
              {!a.active && <Label tone="attention">{t.noAccess}</Label>}
              {canTriage && <IconButton size="sm" label={t.unassign(a.username)} icon={<XIcon />} disabled={busy} onClick={() => put(names.filter((n) => n !== a.username))} />}
            </li>
          ))}
        </ul>
      )}
      {adding && (
        <form onSubmit={add} aria-label={t.addAssignee} className="flex flex-col gap-2">
          <UserPicker label={m.review.common.user} name="username" required hint={t.assigneeHint} />
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={busy}>
              {m.review.common.add}
            </Button>
            <Button type="button" size="sm" variant="invisible" onClick={() => setAdding(false)}>
              {m.review.common.cancel}
            </Button>
          </div>
        </form>
      )}
      {error && <Alert>{error}</Alert>}
    </section>
  );
}

function Labels({ repo, base, issue, refresh }: { repo: Repository; base: string; issue: IssueDetail; refresh: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  const [all, setAll] = useState<LabelList | null>(null);
  const m = useMessages();
  useEffect(() => {
    if (issue.viewer.canTriage) api<LabelList>(labelsApi(repo.fullName)).then(setAll, () => setAll(null));
  }, [issue.viewer.canTriage, repo.fullName]);
  const names = issue.labels.map((l) => l.name);
  const has = (name: string) => names.some((n) => n.toLowerCase() === name.toLowerCase());
  const toggle = (name: string) =>
    run(() => api(`${base}/labels`, { method: "PUT", body: { labels: has(name) ? names.filter((n) => n.toLowerCase() !== name.toLowerCase()) : [...names, name] } })).then(async (ok) => {
      if (ok) await refresh();
    });

  return (
    <section aria-labelledby="labels-heading" className="flex flex-col gap-2 border-b border-line pb-4">
      <div className="flex items-center justify-between">
        <h4 id="labels-heading" className="flex items-center gap-1.5 text-xs font-semibold text-muted">
          <TagIcon size={14} /> {m.review.common.labels}
        </h4>
        {issue.viewer.canTriage && (
          <Menu label={m.review.issue.editLabels} summary={<span className="px-2 py-0.5 text-xs font-semibold text-accent">{m.review.common.edit}</span>} width="w-64">
              <MenuHeading>{m.review.issue.chooseLabels}</MenuHeading>
              {all?.items.length === 0 && (
                <MenuHeading>
                  {m.review.common.noLabelsInRepo} <Link href={labelsHref(repo.fullName)} className="text-accent hover:underline">{m.review.common.labels}</Link>
                </MenuHeading>
              )}
              {all?.items.map((l) => (
                <button key={l.id} type="button" className={menuItemClass} disabled={busy} aria-pressed={has(l.name)} onClick={() => void toggle(l.name)}>
                  <span className="w-4">{has(l.name) && "✓"}</span>
                  <IssueLabel label={l} />
                </button>
              ))}
          </Menu>
        )}
      </div>
      {issue.labels.length === 0 ? (
        <p className="text-xs text-muted">{m.review.issue.noLabels}</p>
      ) : (
        <ul className="flex flex-wrap gap-1.5" aria-label={m.review.common.labels}>
          {issue.labels.map((l) => (
            <li key={l.name}>
              <Link href={issuesHref(repo.fullName, { labels: l.name })}>
                <IssueLabel label={l} />
              </Link>
            </li>
          ))}
        </ul>
      )}
      {error && <Alert>{error}</Alert>}
    </section>
  );
}

const PULL_ICONS = { open: <PullRequestIcon className="text-success" />, merged: <MergeIcon className="text-done" />, closed: <PullRequestClosedIcon className="text-danger" /> } as const;

function LinkedPulls({ repo, issue }: { repo: Repository; issue: IssueDetail }) {
  const t = useMessages().review.issue;
  return (
    <section aria-labelledby="pulls-heading" className="flex flex-col gap-2">
      <h4 id="pulls-heading" className="flex items-center gap-1.5 text-xs font-semibold text-muted">
        <PullRequestIcon size={14} /> {t.linkedPulls}
      </h4>
      {issue.pullRequests.length === 0 ? (
        <p className="text-xs text-muted">
          {fill(t.noLinkedPulls, { code: <code>closes #{issue.number}</code> })}
        </p>
      ) : (
        <ul className="flex flex-col gap-1.5" aria-label={t.linkedPulls}>
          {issue.pullRequests.map((p) => (
            <li key={p.number} className="flex items-start gap-2">
              <span className="mt-0.5">{PULL_ICONS[p.state]}</span>
              <Link href={pullHref(repo.fullName, p.number)} className="min-w-0 break-words hover:text-accent">
                <span className="text-muted">#{p.number}</span> {p.title}
              </Link>
            </li>
          ))}
        </ul>
      )}
      {issue.state === "open" && issue.pullRequests.some((p) => p.state === "open") && <p className="text-xs text-muted">{t.closesOnMerge}</p>}
    </section>
  );
}
