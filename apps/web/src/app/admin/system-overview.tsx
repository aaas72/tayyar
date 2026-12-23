"use client";

import { ADMIN_PATHS, alertDescription, alertTitle, STORAGE_CRITICAL_PERCENT, STORAGE_WARNING_PERCENT, type CodeSearchStatus, type MaintenanceRun, type SystemAlert, type SystemAlertList, type SystemStatus } from "@tayyar/shared";
import Link from "next/link";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Alert, Button, buttonClass, Label, RelativeTime } from "@/components/ui";
import { api, messageFor } from "@/lib/api";
import { runStatus, runSummaryLine } from "@/lib/maintenance";
import { Facts, OverviewCard, type Tone } from "./overview-card";
import { AdvisoryCard, SecuritySummaryCard } from "./security-cards";
import { formatBytes } from "@/lib/repo";
import { serverText } from "@/lib/server-text";
import { useRequireSession } from "@/lib/session";
import { useLocale, useMessages, type Messages } from "@/i18n";

const ROLES = ["ADMIN", "AUDITOR"] as const;
const CODE_SEARCH_ADMIN = "/api/v1/admin/code-search";

const FILL: Record<Tone, string> = {
  success: "bg-success-emphasis",
  attention: "bg-attention",
  danger: "bg-danger-emphasis",
  neutral: "bg-neutral-emphasis",
  accent: "bg-accent",
};
/** Bar widths in 5 % steps: the page CSP allows no inline style. */
const WIDTH = [
  "w-0", "w-[5%]", "w-[10%]", "w-[15%]", "w-[20%]", "w-[25%]", "w-[30%]", "w-[35%]", "w-[40%]", "w-[45%]", "w-[50%]",
  "w-[55%]", "w-[60%]", "w-[65%]", "w-[70%]", "w-[75%]", "w-[80%]", "w-[85%]", "w-[90%]", "w-[95%]", "w-full",
];
export const barWidth = (percent: number) => WIDTH[Math.min(20, Math.max(0, Math.round(percent / 5)))]!;

type OverviewTexts = Messages["admin"]["overview"];
const storageLevel = (t: OverviewTexts): Record<SystemStatus["storage"]["level"], { text: string; tone: Tone }> => ({
  ok: { text: t.levelOk, tone: "success" },
  warning: { text: t.levelWarning, tone: "attention" },
  critical: { text: t.levelCritical, tone: "danger" },
});
const smtpSecurity = (t: OverviewTexts): Record<string, string> => ({ tls: "TLS", starttls: "STARTTLS", none: t.unencrypted });

/** Admin overview, layout A "Kartlar" (chosen 2026-12-07): counts, then one card per area. */
export function SystemOverview() {
  const info = useRequireSession({ roles: [...ROLES] });
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [alerts, setAlerts] = useState<SystemAlertList | null>(null);
  const [search, setSearch] = useState<CodeSearchStatus | null>(null);
  const [loadedAt, setLoadedAt] = useState<Date | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<ReactNode>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const m = useMessages();
  const t = m.admin.overview;
  const { tag } = useLocale();

  const load = useCallback(
    () =>
      Promise.all([
        api<SystemStatus>(ADMIN_PATHS.system),
        api<SystemAlertList>(ADMIN_PATHS.alerts),
        // an older API without code search: the card is left out
        api<CodeSearchStatus>(CODE_SEARCH_ADMIN).catch(() => null),
      ]).then(
        ([s, a, c]) => {
          setStatus(s);
          setAlerts(a);
          setSearch(c);
          setLoadedAt(new Date());
        },
        (err) => setError(messageFor(err)),
      ),
    [],
  );

  useEffect(() => {
    if (info) void load();
  }, [info, load]);

  if (!info) return null;
  const isAdmin = info.user.systemRole === "ADMIN";

  async function act(key: string, action: () => Promise<ReactNode>) {
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      setNotice(await action());
      await load();
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(null);
    }
  }

  const reconcile = () =>
    act("reconcile", async () => {
      await api(ADMIN_PATHS.reconcile, { method: "POST" });
      return (
        <>
          {t.reconcileStartedBefore}{" "}
          <Link className="font-semibold underline" href="/admin/maintenance">
            {t.reconcileStartedLink}
          </Link>{" "}
          {t.reconcileStartedAfter}
        </>
      );
    });
  const rebuildIndex = () =>
    act("search", async () => {
      const r = await api<{ queued: number }>(`${CODE_SEARCH_ADMIN}/rebuild`, { method: "POST", body: {} });
      return t.indexRebuilding(r.queued.toLocaleString(tag));
    });
  const testEmail = () =>
    act("email", async () => {
      const r = await api<{ to: string }>(ADMIN_PATHS.testEmail, { method: "POST" });
      return t.testEmailQueued(r.to);
    });

  return (
    <div className="flex flex-col gap-5">
      {error && <Alert kind="error">{error}</Alert>}
      {notice && <Alert kind="success">{notice}</Alert>}
      {!status && !error && <p className="text-sm text-muted">{m.admin.loading}</p>}
      {status && (
        <>
          <p className="text-sm text-muted">
            Tayyar {status.version.app} · Git {status.version.git} · Node {status.version.node}
            {loadedAt && <> · {t.updated} {loadedAt.toLocaleTimeString(tag, { hour: "2-digit", minute: "2-digit" })}</>}
          </p>
          {alerts && <Alerts list={alerts} />}
          <Counts status={status} />
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            <StorageCard status={status} />
            <RunCard title={t.backup} run={status.maintenance.lastBackup} empty={t.backupEmpty} footer={<MaintenanceLink />} />
            <RunCard
              title={t.reconcile}
              run={status.maintenance.lastReconcile}
              empty={t.reconcileEmpty}
              footer={
                <>
                  {isAdmin && (
                    <Button size="sm" variant="primary" onClick={reconcile} disabled={busy !== null}>
                      {busy === "reconcile" ? t.starting : t.runNow}
                    </Button>
                  )}
                  <MaintenanceLink label={t.report} />
                </>
              }
            />
            <AuditCard status={status} />
            <EmailCard status={status} canTest={isAdmin} busy={busy === "email"} disabled={busy !== null} onTest={testEmail} />
            {search && <CodeSearchCard status={search} canRebuild={isAdmin} busy={busy === "search"} disabled={busy !== null} onRebuild={rebuildIndex} />}
            {isAdmin && <AdvisoryCard />}
            <SecuritySummaryCard />
            <RunCard title={t.restore} run={status.maintenance.lastRestore} empty={t.restoreEmpty} tone="accent" />
          </div>
        </>
      )}
    </div>
  );
}

function Counts({ status: { counts, database } }: { status: SystemStatus }) {
  const t = useMessages().admin.overview;
  const { tag } = useLocale();
  const items: [string, ReactNode][] = [
    [counts.users.active.toLocaleString(tag), t.activeUsers(counts.users.suspended)],
    [counts.projects.toLocaleString(tag), t.projects],
    [counts.repositories.active.toLocaleString(tag), t.repos(counts.repositories.trash)],
    [counts.openPullRequests.toLocaleString(tag), t.openPulls],
    [formatBytes(database.sizeBytes), t.database],
  ];
  return (
    <dl className="grid grid-cols-2 overflow-hidden rounded-md border border-line bg-canvas sm:grid-cols-3 lg:grid-cols-5" aria-label={t.counts}>
      {items.map(([value, label]) => (
        <div key={String(label)} className="flex flex-col-reverse justify-end border-line-muted px-4 py-3 lg:[&:not(:first-child)]:border-l">
          <dt className="text-xs text-muted">{label}</dt>
          <dd className="text-2xl font-semibold tabular-nums tracking-tight">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function StorageCard({ status: { storage } }: { status: SystemStatus }) {
  const t = useMessages().admin.overview;
  const { tag } = useLocale();
  const level = storageLevel(t)[storage.level];
  const used = storage.totalBytes - storage.freeBytes;
  const block = storage.writeBlock === "write_freeze" ? t.writeFrozen : storage.writeBlock === "storage_full" ? t.writeFull : t.writeOpen;
  const percent = t.percent(storage.usedPercent.toLocaleString(tag, { maximumFractionDigits: 1 }));
  return (
    <OverviewCard title={t.storage} tone={storage.writeBlock === "storage_full" ? "danger" : level.tone} badge={<Label tone={level.tone}>{`${percent} · ${level.text}`}</Label>}>
      <div className="h-2 overflow-hidden rounded-full bg-inset" role="meter" aria-label={t.diskUsage} aria-valuemin={0} aria-valuemax={100} aria-valuenow={storage.usedPercent}>
        <div className={`h-full rounded-full ${FILL[level.tone]} ${barWidth(storage.usedPercent)}`} />
      </div>
      <Facts
        rows={[
          [t.used, `${formatBytes(used)} / ${formatBytes(storage.totalBytes)}`],
          [t.free, formatBytes(storage.freeBytes)],
          ...(storage.pagesBytes !== undefined ? [[t.pagesSites, formatBytes(storage.pagesBytes)] as [string, ReactNode]] : []),
          [t.gitWrite, block],
        ]}
      />
      <p className="text-xs text-muted">{t.thresholds(STORAGE_WARNING_PERCENT, STORAGE_CRITICAL_PERCENT)}</p>
    </OverviewCard>
  );
}

function RunCard({ title, run, empty, footer, tone }: { title: string; run: MaintenanceRun | null; empty: string; footer?: ReactNode; tone?: Tone }) {
  const t = useMessages().admin.overview;
  if (!run) {
    return (
      <OverviewCard title={title} tone={tone ?? "neutral"} badge={<Label>{t.none}</Label>} footer={footer}>
        <p className="text-sm text-muted">{empty}</p>
      </OverviewCard>
    );
  }
  const st = runStatus(run);
  return (
    <OverviewCard title={title} tone={st.tone} badge={<Label tone={st.tone}>{st.text}</Label>} footer={footer}>
      <p className="text-lg font-semibold">
        <RelativeTime value={run.finishedAt ?? run.startedAt} />
      </p>
      <p className="text-sm text-muted">{runSummaryLine(run)}</p>
    </OverviewCard>
  );
}

function AuditCard({ status: { maintenance } }: { status: SystemStatus }) {
  const m = useMessages();
  const t = m.admin.overview;
  const { tag } = useLocale();
  const run = maintenance.lastAuditVerify;
  const st = run ? runStatus(run) : { text: t.notVerified, tone: "neutral" as const };
  return (
    <OverviewCard
      title={m.adminSections.audit}
      tone={st.tone}
      badge={<Label tone={st.tone}>{st.text}</Label>}
      footer={
        <Link className={buttonClass("secondary", "sm")} href="/admin/audit">
          {t.openAudit}
        </Link>
      }
    >
      <Facts
        rows={[
          [t.lastVerify, run ? <RelativeTime value={run.finishedAt ?? run.startedAt} /> : "—"],
          [t.lastSealed, maintenance.lastSeal ? <>#{Number(maintenance.lastSeal.seq).toLocaleString(tag)}{maintenance.lastSeal.at && <> · <RelativeTime value={maintenance.lastSeal.at} /></>}</> : "—"],
          [t.unsealed, maintenance.unsealed.toLocaleString(tag)],
        ]}
      />
    </OverviewCard>
  );
}

function CodeSearchCard({ status, canRebuild, busy, disabled, onRebuild }: { status: CodeSearchStatus; canRebuild: boolean; busy: boolean; disabled: boolean; onRebuild: () => void }) {
  const m = useMessages();
  const t = m.admin.overview;
  const { tag } = useLocale();
  if (!status.enabled) {
    return (
      <OverviewCard title={t.codeSearch} tone="neutral" badge={<Label>{t.off}</Label>}>
        <p className="text-sm text-muted">{t.codeSearchOff}</p>
      </OverviewCard>
    );
  }
  const r = status.repositories;
  const waiting = r.queued + r.running;
  const tone: Tone = r.failed > 0 ? "attention" : waiting > 0 ? "accent" : "success";
  return (
    <OverviewCard
      title={t.codeSearch}
      tone={tone}
      badge={<Label tone={tone}>{r.failed > 0 ? t.errors(r.failed) : waiting > 0 ? t.indexing : t.upToDate}</Label>}
      footer={
        canRebuild && (
          <Button size="sm" variant="secondary" onClick={onRebuild} disabled={disabled}>
            {busy ? t.starting : t.rebuildIndex}
          </Button>
        )
      }
    >
      <Facts
        rows={[
          [t.indexedRepos, `${r.ready.toLocaleString(tag)} / ${r.total.toLocaleString(tag)}`],
          [t.queued, waiting.toLocaleString(tag)],
          [t.files, status.files.toLocaleString(tag)],
          [t.onDisk, formatBytes(status.diskBytes)],
          ...(r.partial > 0 ? [[t.partial, r.partial.toLocaleString(tag)] as [string, ReactNode]] : []),
        ]}
      />
      {status.failures.length > 0 && (
        <ul aria-label={t.notIndexed} className="flex flex-col gap-1 text-xs">
          {status.failures.slice(0, 5).map((f) => (
            <li key={`${f.namespace}/${f.slug}`}>
              <span className="font-semibold">{`${f.namespace}/${f.slug}`}</span>: <span className="text-muted">{serverText(m, f.error)}</span>
            </li>
          ))}
        </ul>
      )}
    </OverviewCard>
  );
}

function EmailCard({ status: { email }, canTest, busy, disabled, onTest }: { status: SystemStatus; canTest: boolean; busy: boolean; disabled: boolean; onTest: () => void }) {
  const t = useMessages().admin.overview;
  const { tag } = useLocale();
  if (!email.enabled || !email.smtp) {
    return (
      <OverviewCard title={t.email} tone="neutral" badge={<Label>{t.off}</Label>}>
        <p className="text-sm text-muted">{t.emailOff}</p>
      </OverviewCard>
    );
  }
  const tone: Tone = email.last24h.failed > 0 ? "attention" : "success";
  return (
    <OverviewCard
      title={t.email}
      tone={tone}
      badge={<Label tone={tone}>{email.last24h.failed > 0 ? t.errors(email.last24h.failed) : t.on}</Label>}
      footer={
        canTest && (
          <Button size="sm" onClick={onTest} disabled={disabled}>
            {busy ? t.sending : t.sendTestEmail}
          </Button>
        )
      }
    >
      <Facts
        rows={[
          [t.server, `${email.smtp.host}:${email.smtp.port} · ${smtpSecurity(t)[email.smtp.security] ?? email.smtp.security}`],
          [t.last24h, t.sentFailed(email.last24h.sent, email.last24h.failed)],
          [t.queued, email.backlog.toLocaleString(tag)],
        ]}
      />
    </OverviewCard>
  );
}

function MaintenanceLink({ label }: { label?: string }) {
  const t = useMessages().admin.overview;
  return (
    <Link className={buttonClass("secondary", "sm")} href="/admin/maintenance">
      {label ?? t.maintenanceHistory} →
    </Link>
  );
}

const severity = (t: OverviewTexts): Record<SystemAlert["severity"], { text: string; tone: Tone }> => ({
  critical: { text: t.levelCritical, tone: "danger" },
  warning: { text: t.levelWarning, tone: "attention" },
});

/** Built-in alerts (ADR-056 §7): open ones first; those closed in the last 7 days folded away. */
function Alerts({ list }: { list: SystemAlertList }) {
  const t = useMessages().admin.overview;
  const { locale } = useLocale();
  const SEVERITY = severity(t);
  const worst = list.open.some((a) => a.severity === "critical") ? "danger" : list.open.length ? "attention" : "success";
  return (
    <section className={`rounded-md border border-l-4 border-line bg-canvas ${worst === "danger" ? "border-l-danger-emphasis" : worst === "attention" ? "border-l-attention" : "border-l-success-emphasis"}`} aria-label={t.alerts}>
      <header className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
        <h2 className="text-base font-semibold">{list.open.length ? t.openAlerts(list.open.length) : t.noOpenAlerts}</h2>
        <p className="text-xs text-muted">{t.alertsNote}</p>
      </header>
      {list.open.length > 0 && (
        <ul className="divide-y divide-line-muted border-t border-line-muted">
          {list.open.map((a) => (
            <AlertRow key={a.id} alert={a} />
          ))}
        </ul>
      )}
      {list.recent.length > 0 && (
        <details className="border-t border-line-muted px-4 py-2 text-sm">
          <summary className="cursor-pointer text-muted">{t.recentlyClosed(list.recent.length)}</summary>
          <ul className="mt-2 flex flex-col gap-1">
            {list.recent.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-2">
                <Label tone={SEVERITY[a.severity].tone}>{SEVERITY[a.severity].text}</Label>
                <span className="font-medium">{alertTitle(a.kind, locale)}</span>
                <span className="text-muted">
                  {t.opened} <RelativeTime value={a.openedAt} /> · {t.closed} <RelativeTime value={a.resolvedAt!} />
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function AlertRow({ alert }: { alert: SystemAlert }) {
  const t = useMessages().admin.overview;
  const { locale } = useLocale();
  const sev = severity(t)[alert.severity];
  return (
    <li className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:items-start sm:gap-3">
      <Label tone={sev.tone}>{sev.text}</Label>
      <div className="min-w-0 flex-1">
        <p className="font-semibold">{alertTitle(alert.kind, locale)}</p>
        <p className="text-sm text-muted">{alertDescription(alert.kind, alert.severity, alert.details, locale)}</p>
      </div>
      <p className="whitespace-nowrap text-xs text-muted">
        {t.opened} <RelativeTime value={alert.openedAt} />
      </p>
    </li>
  );
}
