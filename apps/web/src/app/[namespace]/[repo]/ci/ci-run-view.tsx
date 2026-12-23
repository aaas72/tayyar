"use client";

import { CI_LOG_RETENTION_DAYS, type CiJob, type CiLog, type CiRun, type CiStateName, type CiStep } from "@tayyar/shared";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BranchIcon, ChevronDownIcon, ChevronRightIcon, GlobeIcon, RerunIcon, XIcon } from "@/components/icons";
import { Alert, Box, Button, RelativeTime } from "@/components/ui";
import { api } from "@/lib/api";
import { ANSI_RESET, CI_STATE, CiStateIcon, ciApi, ciHref, ciMessage, ciRunHref, duration, EVENT_TEXT, parseAnsi, type AnsiSegment } from "@/lib/ci";
import { PagesStateIcon } from "@/lib/pages";
import { pullHref } from "@/lib/pull";
import { paramsOf, serverText } from "@/lib/server-text";
import { commitHref, shortOid } from "@/lib/repo";
import { RepoHeader } from "../repo-header";
import { useRepo } from "../use-repo";
import { useMessages } from "@/i18n";

const ACTIVE: CiStateName[] = ["queued", "running"];
const RUN_REFRESH_MS = 3000;
const LOG_REFRESH_MS = 2000;
const DAY_MS = 86_400_000;

/** The job to open first: a failed one, else a running one, else the first. */
function firstJob(run: CiRun): string | null {
  const pick = run.jobs.find((j) => j.state === "failure" || j.state === "error") ?? run.jobs.find((j) => j.state === "running") ?? run.jobs[0];
  return pick?.id ?? null;
}

/**
 * One run (ADR-060 §12, layout A chosen by the product owner): the jobs on
 * the left, the selected job's steps and log on the right. The failed step
 * opens by itself; while the run is active the page and the log follow it.
 */
export function CiRunView() {
  const { info, repo, failure } = useRepo();
  const params = useParams<{ number: string }>();
  const router = useRouter();
  const number = Number(params.number);
  const [run, setRun] = useState<CiRun | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const m = useMessages();
  const t = m.review.ci;

  const load = useCallback(() => {
    if (!repo) return;
    api<CiRun>(`${ciApi(repo.fullName)}/runs/${number}`).then(
      (r) => {
        setRun(r);
        setSelected((s) => (s && r.jobs.some((j) => j.id === s) ? s : firstJob(r)));
      },
      (err) => setError(ciMessage(err)),
    );
  }, [repo, number]);
  useEffect(load, [load]);
  const active = run ? ACTIVE.includes(run.state) || run.jobs.some((j) => ACTIVE.includes(j.state)) : false;
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(load, RUN_REFRESH_MS);
    return () => clearInterval(timer);
  }, [active, load]);

  if (!info) return null;
  if (failure) return <Alert>{failure}</Alert>;
  if (!repo) return null;

  async function act(path: "rerun" | "cancel") {
    setBusy(true);
    setError(null);
    try {
      const next = await api<CiRun>(`${ciApi(repo!.fullName)}/runs/${number}/${path}`, { method: "POST" });
      if (path === "rerun") router.push(ciRunHref(repo!.fullName, next.number));
      else load();
    } catch (err) {
      setError(ciMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const job = run?.jobs.find((j) => j.id === selected) ?? null;
  const canAct = Boolean(run?.canRun) && !repo.isArchived;
  return (
    <>
      <RepoHeader repo={repo} active="ci" />
      <nav aria-label={t.breadcrumb} className="text-sm">
        <Link href={ciHref(repo.fullName)} className="text-accent hover:underline">
          CI
        </Link>
        <span className="text-muted"> / </span>
        <span>#{number}</span>
      </nav>
      {error && <Alert>{error}</Alert>}
      {run && (
        <>
          <header className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex min-w-0 items-start gap-3">
              <span className="mt-1">
                <CiStateIcon state={run.state} size={24} />
              </span>
              <div className="min-w-0">
                <h3 className="text-xl font-semibold break-words">
                  {run.title || shortOid(run.sha)} <span className="font-normal text-muted">#{run.number}</span>
                </h3>
                <p className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm text-muted">
                  <span className={`font-medium ${CI_STATE[run.state].tone}`}>{CI_STATE[run.state].text}</span>
                  <span aria-hidden>·</span>
                  <span>
                    {EVENT_TEXT[run.event]}
                    {run.pullRequest !== null && (
                      <>
                        {" "}
                        (
                        <Link href={pullHref(repo.fullName, run.pullRequest)} className="text-accent hover:underline">
                          PR #{run.pullRequest}
                        </Link>
                        )
                      </>
                    )}
                    {run.rerunOf !== null && (
                      <>
                        {" "}
                        (
                        <Link href={ciRunHref(repo.fullName, run.rerunOf)} className="text-accent hover:underline">
                          #{run.rerunOf}
                        </Link>
                        )
                      </>
                    )}
                  </span>
                  <span aria-hidden>·</span>
                  <span className="inline-flex items-center gap-1 font-mono">
                    <BranchIcon size={12} />
                    {run.branch}
                  </span>
                  <Link href={commitHref(repo.fullName, run.sha)} className="font-mono hover:text-accent hover:underline" title={run.sha}>
                    {shortOid(run.sha)}
                  </Link>
                  <span aria-hidden>·</span>
                  <span>{run.triggeredBy.username}</span>
                  <RelativeTime value={run.createdAt} />
                  {duration(run.startedAt, run.finishedAt) && (
                    <>
                      <span aria-hidden>·</span>
                      <span>{duration(run.startedAt, run.finishedAt)}</span>
                    </>
                  )}
                </p>
              </div>
            </div>
            {canAct && (
              <div className="flex gap-2">
                {active ? (
                  <Button type="button" variant="outline-danger" disabled={busy} leading={<XIcon />} onClick={() => void act("cancel")}>
                    {t.cancel}
                  </Button>
                ) : (
                  <Button type="button" variant="secondary" disabled={busy} leading={<RerunIcon />} onClick={() => void act("rerun")}>
                    {t.rerun}
                  </Button>
                )}
              </div>
            )}
          </header>
          {run.configError && (
            <Alert>
              <p className="font-semibold">{t.configError}</p>
              <p className="mt-1 font-mono text-xs">{serverText(m, run.configError, paramsOf(run, "configErrorParams"))}</p>
              <p className="mt-1">{t.configErrorHint}</p>
            </Alert>
          )}
          {run.jobs.length > 0 && (
            <div className="grid gap-4 lg:grid-cols-[15rem_minmax(0,1fr)]">
              <nav aria-label={t.jobs}>
                <ul className="flex flex-col gap-1">
                  {run.jobs.map((j) => (
                    <li key={j.id}>
                      <button
                        type="button"
                        aria-current={j.id === selected ? "true" : undefined}
                        onClick={() => setSelected(j.id)}
                        className={`flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm hover:bg-inset ${
                          j.id === selected ? "bg-inset font-semibold" : ""
                        }`}
                      >
                        <CiStateIcon state={j.state} />
                        <span className="min-w-0 flex-1 truncate">{j.name}</span>
                        <span className="text-xs font-normal text-muted">{duration(j.startedAt, j.finishedAt)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </nav>
              {job && <JobPanel key={job.id} fullName={repo.fullName} job={job} />}
            </div>
          )}
        </>
      )}
    </>
  );
}

/** Log chunks grouped by step; null holds the runner's own lines (setup). */
type Logs = Map<number | null, string>;

function useJobLog(fullName: string, job: CiJob): { logs: Logs; error: string | null; loaded: boolean } {
  const [logs, setLogs] = useState<Logs>(new Map());
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const after = useRef(-1);
  const done = useRef(false);
  const finished = !ACTIVE.includes(job.state);

  const fetchMore = useCallback(async () => {
    try {
      for (;;) {
        const page = await api<CiLog>(`${ciApi(fullName)}/jobs/${job.id}/log?${new URLSearchParams({ after: String(after.current) })}`);
        if (page.chunks.length > 0) {
          after.current = page.chunks.at(-1)!.seq;
          setLogs((prev) => {
            const next = new Map(prev);
            for (const c of page.chunks) next.set(c.step, (next.get(c.step) ?? "") + c.content);
            return next;
          });
        }
        done.current = page.done;
        if (!page.more) break;
      }
      setError(null);
    } catch (err) {
      setError(ciMessage(err));
    } finally {
      setLoaded(true);
    }
  }, [fullName, job.id]);

  useEffect(() => {
    void fetchMore();
  }, [fetchMore]);
  useEffect(() => {
    // once the job is over, one more fetch picks up the last lines
    if (finished && done.current) return;
    const timer = setInterval(() => {
      if (!done.current) void fetchMore();
    }, LOG_REFRESH_MS);
    return () => clearInterval(timer);
  }, [finished, fetchMore]);
  return { logs, error, loaded };
}

function JobPanel({ fullName, job }: { fullName: string; job: CiJob }) {
  const { logs, error, loaded } = useJobLog(fullName, job);
  // Open: what the user opened; otherwise the failed or the running step.
  const [toggled, setToggled] = useState<Map<number, boolean>>(new Map());
  const auto = (s: CiStep) => s.state === "failure" || s.state === "error" || s.state === "running";
  const isOpen = (s: CiStep) => toggled.get(s.index) ?? auto(s);
  const setup = logs.get(null);
  const [openedAt] = useState(() => Date.now());
  const m = useMessages();
  const t = m.review.ci;
  const expired = loaded && logs.size === 0 && job.finishedAt !== null && openedAt - Date.parse(job.finishedAt) > CI_LOG_RETENTION_DAYS * DAY_MS;

  return (
    <Box aria-label={t.job(job.name)} className="min-w-0">
      <div className="flex flex-wrap items-center gap-2 border-b border-line bg-subtle px-4 py-2.5 text-sm">
        <CiStateIcon state={job.state} />
        <span className="font-semibold">{job.name}</span>
        <span className="font-mono text-xs text-muted">{job.image}</span>
        <span className="ml-auto text-xs text-muted">
          {CI_STATE[job.state].text}
          {duration(job.startedAt, job.finishedAt) && ` · ${duration(job.startedAt, job.finishedAt)}`}
        </span>
      </div>
      <div className="flex flex-col gap-2 p-3">
        {job.error && <Alert>{job.error}</Alert>}
        {/* ADR-066 §10: this job's output went to Pages */}
        {job.pages && (
          <div className="flex flex-wrap items-center gap-2 px-1 text-sm">
            <GlobeIcon className="text-muted" />
            <span>{job.pages.state === "ready" ? t.pagesDeployed : t.pagesDeployment}</span>
            <PagesStateIcon state={job.pages.state} />
            <Link href={`/${fullName}/settings#pages`} className="text-xs text-accent hover:underline">
              {t.pagesSettings}
            </Link>
            {job.pages.error && <span className="w-full text-xs text-danger">{serverText(m, job.pages.error, paramsOf(job.pages, "errorParams"))}</span>}
          </div>
        )}
        {job.cancelRequested && ACTIVE.includes(job.state) && <Alert kind="info">{t.cancelRequested}</Alert>}
        {error && <Alert>{error}</Alert>}
        {job.state === "queued" && <p className="px-1 text-sm text-muted">{t.queued}</p>}
        {expired && <p className="px-1 text-sm text-muted">{t.logsExpired(CI_LOG_RETENTION_DAYS)}</p>}
        {setup && <StepSection title={t.setupStep} state={null} open={toggled.get(-1) ?? false} onToggle={() => setToggled(new Map(toggled).set(-1, !(toggled.get(-1) ?? false)))} text={setup} />}
        {job.steps.map((s) => (
          <StepSection
            key={s.index}
            title={s.name}
            state={s.state}
            took={duration(s.startedAt, s.finishedAt)}
            exitCode={s.exitCode}
            script={s.script}
            open={isOpen(s)}
            onToggle={() => setToggled(new Map(toggled).set(s.index, !isOpen(s)))}
            text={logs.get(s.index) ?? ""}
          />
        ))}
        {job.logTruncated && <p className="px-1 text-xs text-muted">{t.logTruncated}</p>}
      </div>
    </Box>
  );
}

function StepSection(props: {
  title: string;
  state: CiStateName | null;
  took?: string | null;
  exitCode?: number | null;
  script?: string;
  open: boolean;
  onToggle: () => void;
  text: string;
}) {
  const { title, state, took, exitCode, script, open, onToggle, text } = props;
  const t = useMessages().review.ci;
  return (
    <section className="rounded-md border border-line-muted">
      <h4>
        <button type="button" aria-expanded={open} onClick={onToggle} className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm hover:bg-subtle">
          {open ? <ChevronDownIcon className="text-muted" /> : <ChevronRightIcon className="text-muted" />}
          {state && <CiStateIcon state={state} />}
          <span className="min-w-0 flex-1 truncate font-medium">{title}</span>
          {exitCode !== null && exitCode !== undefined && exitCode !== 0 && <span className="text-xs text-danger">{t.exitCode(exitCode)}</span>}
          {took && <span className="text-xs text-muted">{took}</span>}
        </button>
      </h4>
      {open && <LogLines script={script} text={text} />}
    </section>
  );
}

/** Log text as numbered lines with ANSI colours; React escapes the text, nothing is HTML. */
function LogLines({ script, text }: { script?: string; text: string }) {
  const lines = useMemo(() => {
    const out: AnsiSegment[][] = [];
    let state = ANSI_RESET;
    const raw = text.replace(/\r\n/g, "\n").split("\n");
    if (raw.at(-1) === "") raw.pop();
    for (const line of raw) {
      // a carriage return redraws the line (progress bars): keep what was drawn last
      const parsed = parseAnsi(line.slice(line.lastIndexOf("\r") + 1), state);
      state = parsed.state;
      out.push(parsed.segments);
    }
    return out;
  }, [text]);
  const t = useMessages().review.ci;
  return (
    <div className="overflow-x-auto border-t border-line-muted bg-subtle py-2 font-mono text-xs leading-5">
      {/* The runner logs the command as the step's first line; before that, show what will run. */}
      {script && lines.length === 0 && (
        <div className="px-3 pb-1 text-muted">
          {script
            .trimEnd()
            .split("\n")
            .map((l, i) => (
              <div key={i} className="whitespace-pre">
                {i === 0 ? "$ " : "  "}
                {l}
              </div>
            ))}
        </div>
      )}
      {lines.length === 0 ? (
        !script && <p className="px-3 text-muted">{t.noOutput}</p>
      ) : (
        <ol aria-label={t.log}>
          {lines.map((segments, i) => (
            <li key={i} className="flex hover:bg-inset">
              <span className="w-12 shrink-0 select-none pr-3 text-right text-muted" aria-hidden>
                {i + 1}
              </span>
              <span className="whitespace-pre-wrap break-all pr-3">
                {segments.map((s, j) =>
                  s.className ? (
                    <span key={j} className={s.className}>
                      {s.text}
                    </span>
                  ) : (
                    s.text
                  ),
                )}
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
