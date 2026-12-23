"use client";

import { ADMIN_PATHS, REPO_MAINTENANCE_PATHS, type MaintenanceKind, type MaintenanceRun, type MaintenanceRunList } from "@tayyar/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Box, BoxHeader, Button, Label, RelativeTime } from "@/components/ui";
import { api, messageFor } from "@/lib/api";
import { KIND_LABEL, RECONCILE_FINDINGS, runStatus, runSummaryLine } from "@/lib/maintenance";
import { formatBytes } from "@/lib/repo";
import { useRequireSession } from "@/lib/session";
import { useLocale, useMessages } from "@/i18n";

const ROLES = ["ADMIN", "AUDITOR"] as const;
const KINDS = ["backup", "restore", "reconcile", "audit_verify", "repo_maintenance", "repo_fsck"] as const;
/** While a run is RUNNING the list refreshes this often, at most POLL_LIMIT times. */
export const POLL_MS = 2000;
const POLL_LIMIT = 150;

/** Maintenance runs and their reports (ADR-050 §7, §9). ADMIN may start a reconcile (report only). */
export function MaintenanceView() {
  const info = useRequireSession({ roles: [...ROLES] });
  const [kind, setKind] = useState<MaintenanceKind | "">("");
  const [runs, setRuns] = useState<MaintenanceRun[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const polls = useRef(0);
  const t = useMessages().admin.maintenance;

  const load = useCallback(
    (k: MaintenanceKind | "") =>
      api<MaintenanceRunList>(`${ADMIN_PATHS.maintenanceRuns}?${new URLSearchParams({ limit: "50", ...(k ? { kind: k } : {}) })}`).then(
        (l) => setRuns(l.items),
        (err) => setError(messageFor(err)),
      ),
    [],
  );

  useEffect(() => {
    if (info) void load(kind);
  }, [info, kind, load]);

  // Refresh while something runs (a reconcile started here, or a backup on the server).
  const running = runs?.some((r) => r.status === "RUNNING") ?? false;
  useEffect(() => {
    if (!running || polls.current >= POLL_LIMIT) return;
    const timer = setTimeout(() => {
      polls.current++;
      void load(kind);
    }, POLL_MS);
    return () => clearTimeout(timer);
  }, [running, runs, kind, load]);

  if (!info) return null;
  const isAdmin = info.user.systemRole === "ADMIN";

  const reconcile = () => start(ADMIN_PATHS.reconcile, t.reconcileStarted);

  async function start(path: string, started: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api(path, { method: "POST" });
      setNotice(started);
      polls.current = 0;
      await load(kind);
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {error && <Alert kind="error">{error}</Alert>}
      {notice && <Alert kind="success">{notice}</Alert>}
      <Box>
        <BoxHeader className="justify-between">
          <div role="group" aria-label={t.kind} className="flex flex-wrap gap-1">
            {(["", ...KINDS] as const).map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={kind === k}
                onClick={() => setKind(k)}
                className={`rounded-full border px-3 py-0.5 text-sm ${kind === k ? "border-brand bg-brand-subtle font-semibold text-fg" : "border-line text-muted hover:text-fg"}`}
              >
                {k ? KIND_LABEL[k] : t.all}
              </button>
            ))}
          </div>
          {isAdmin && (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" onClick={() => start(REPO_MAINTENANCE_PATHS.maintenance, t.repoMaintenanceStarted)} disabled={busy}>
                {t.runRepoMaintenance}
              </Button>
              <Button size="sm" variant="secondary" onClick={() => start(REPO_MAINTENANCE_PATHS.fsck, t.fsckStarted)} disabled={busy}>
                {t.runFsck}
              </Button>
              <Button size="sm" variant="primary" onClick={reconcile} disabled={busy}>
                {busy ? t.starting : t.runReconcile}
              </Button>
            </div>
          )}
        </BoxHeader>
        <p className="border-b border-line-muted px-4 py-2 text-xs text-muted">
          {t.scheduleBefore} <code className="whitespace-nowrap font-mono">reconcile --apply</code>
          {t.scheduleAfter}
        </p>
        {runs && runs.length === 0 && <p className="px-4 py-6 text-sm text-muted">{t.noRuns}</p>}
        {runs && runs.length > 0 && (
          <ul className="divide-y divide-line-muted">
            {runs.map((r) => (
              <RunRow key={r.id} run={r} />
            ))}
          </ul>
        )}
      </Box>
    </div>
  );
}

export function RunRow({ run }: { run: MaintenanceRun }) {
  const t = useMessages().admin.maintenance;
  const { tag } = useLocale();
  const date = (iso: string) => new Date(iso).toLocaleString(tag);
  const st = runStatus(run);
  return (
    <li>
      <details className="group">
        <summary className="grid cursor-pointer list-none grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 px-4 py-3 text-sm hover:bg-subtle sm:grid-cols-[10rem_minmax(0,1fr)_auto]">
          <span className="font-semibold">{KIND_LABEL[run.kind]}</span>
          <span className="row-start-2 min-w-0 truncate text-muted sm:row-start-auto">{runSummaryLine(run)}</span>
          <span className="col-start-2 row-span-2 row-start-1 flex flex-col items-end gap-1 sm:col-start-auto sm:row-span-1 sm:row-start-auto sm:flex-row sm:items-center sm:gap-3">
            <Label tone={st.tone}>{st.text}</Label>
            <span className="text-xs text-muted">
              <RelativeTime value={run.startedAt} />
            </span>
          </span>
        </summary>
        <div className="flex flex-col gap-3 bg-subtle px-4 py-3 text-xs">
          <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[9rem_minmax(0,1fr)]">
            <dt className="font-semibold text-muted">{t.started}</dt>
            <dd>{date(run.startedAt)}</dd>
            <dt className="font-semibold text-muted">{t.finished}</dt>
            <dd>{run.finishedAt ? date(run.finishedAt) : "—"}</dd>
            <dt className="font-semibold text-muted">{t.triggeredBy}</dt>
            <dd>{run.triggeredBy ?? t.system}</dd>
            {run.kind === "backup" && typeof run.summary.dir === "string" && (
              <>
                <dt className="font-semibold text-muted">{t.backupDir}</dt>
                <dd className="font-mono">{run.summary.dir}</dd>
              </>
            )}
            {run.kind === "backup" && typeof run.summary.bytes === "number" && (
              <>
                <dt className="font-semibold text-muted">{t.size}</dt>
                <dd>{formatBytes(run.summary.bytes)}</dd>
              </>
            )}
          </dl>
          {run.kind === "reconcile" && !run.summary.error && <ReconcileReport summary={run.summary} />}
          <details>
            <summary className="cursor-pointer text-muted">{t.rawReport}</summary>
            <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-all rounded-md border border-line bg-canvas p-2 font-mono">{JSON.stringify(run.summary, null, 2)}</pre>
          </details>
        </div>
      </details>
    </li>
  );
}

type Finding = { count?: number; items?: unknown[]; sample?: unknown[] };

/** Reconcile findings: counts and the first items of each list, as plain text. */
function ReconcileReport({ summary }: { summary: Record<string, unknown> }) {
  const t = useMessages().admin.maintenance;
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {RECONCILE_FINDINGS.map(([key, label]) => {
        const f = (summary[key] ?? {}) as Finding;
        const items = f.items ?? f.sample ?? [];
        return (
          <section key={key} className="rounded-md border border-line bg-canvas p-2">
            <h3 className="flex justify-between font-semibold">
              <span>{label}</span>
              <span className={f.count ? "text-attention" : "text-muted"}>{f.count ?? 0}</span>
            </h3>
            {items.length > 0 && (
              <ul className="mt-1 flex flex-col gap-0.5 font-mono text-[11px] text-muted">
                {items.slice(0, 10).map((item, i) => (
                  <li key={i} className="truncate" title={describe(item)}>
                    {describe(item)}
                  </li>
                ))}
                {items.length > 10 && <li>{t.more(items.length - 10)}</li>}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}

const describe = (item: unknown): string => {
  if (!item || typeof item !== "object") return String(item);
  const o = item as Record<string, unknown>;
  return [o.fullName ?? o.path ?? o.repositoryId ?? o.seq, o.number !== undefined ? `#${String(o.number)}` : "", o.tagName ?? "", o.action ?? "", o.location ?? ""]
    .filter((v) => v !== "" && v !== undefined)
    .map(String)
    .join(" · ");
};
