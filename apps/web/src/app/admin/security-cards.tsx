"use client";

import { ADVISORY_STALE_DAYS, ADVISORY_UPLOAD_MAX_BYTES, ECOSYSTEMS, type AdvisoryStatus, type Ecosystem, type SecuritySummary } from "@tayyar/shared";
import Link from "next/link";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Alert, Button, Label, RelativeTime, SelectField } from "@/components/ui";
import { api } from "@/lib/api";
import { securityHref, securityMessage } from "@/lib/security";
import { paramsOf, serverText } from "@/lib/server-text";
import { Facts, OverviewCard, type Tone } from "./overview-card";
import { useLocale, useMessages } from "@/i18n";

const ADVISORIES = "/api/v1/admin/security/advisories";
const SUMMARY = "/api/v1/admin/security/summary";
const POLL_MS = 3000;

/**
 * "Güvenlik açığı veritabanı" (ADR-074 §9, ADMIN): per ecosystem when and
 * how the OSV data was last updated, the last error, an archive upload and,
 * with the online download configured, "Şimdi güncelle". Imports run in the
 * background; the card polls while one runs.
 */
export function AdvisoryCard() {
  const [status, setStatus] = useState<AdvisoryStatus | null>(null);
  const [ecosystem, setEcosystem] = useState<Ecosystem>("npm");
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const m = useMessages();
  const t = m.admin.advisories;
  const { tag } = useLocale();

  // an older API without this endpoint: the card is left out, like the code search card
  const load = useCallback(() => api<AdvisoryStatus>(ADVISORIES).then(setStatus, () => undefined), []);
  useEffect(() => {
    void load();
  }, [load]);
  const busy = status?.busy ?? false;
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(timer);
  }, [busy, load]);

  if (!status) return null;

  const run = async (action: () => Promise<AdvisoryStatus>, started: string) => {
    setSending(true);
    setError(null);
    setNotice(null);
    try {
      setStatus(await action());
      setNotice(started);
    } catch (err) {
      setError(securityMessage(err));
    } finally {
      setSending(false);
    }
  };
  const upload = () => {
    if (!file) return;
    if (file.size > ADVISORY_UPLOAD_MAX_BYTES) {
      setError(t.tooLarge);
      return;
    }
    void run(
      () => api<AdvisoryStatus>(`${ADVISORIES}/${ecosystem}/upload`, { method: "POST", raw: { data: file, type: "application/zip" } }),
      t.uploaded(ecosystem),
    );
  };
  const syncNow = () => void run(() => api<AdvisoryStatus>(`${ADVISORIES}/sync`, { method: "POST" }), t.syncStarted);

  const failed = status.sources.some((s) => s.lastError !== null);
  const stale = status.sources.some((s) => s.stale);
  const tone: Tone = busy ? "accent" : failed || stale ? "attention" : "success";
  const missing = status.sources.filter((s) => s.importedAt === null).length;
  const badge = busy
    ? t.updating
    : missing === status.sources.length
      ? t.notLoaded
      : missing > 0
        ? t.incomplete
        : stale
          ? t.stale
          : failed
            ? t.lastFailed
            : t.upToDate;
  const sourceText: Record<string, string> = { online: t.sourceOnline, upload: t.sourceUpload, cli: t.sourceCli };

  return (
    <OverviewCard
      title={t.title}
      tone={tone}
      badge={<Label tone={tone}>{badge}</Label>}
      footer={
        status.online && (
          <Button size="sm" variant="secondary" onClick={syncNow} disabled={busy || sending}>
            {t.syncNow}
          </Button>
        )
      }
    >
      {status.sources.map((s) => (
        <div key={s.ecosystem} className="flex flex-col gap-1">
          <h3 className="text-sm font-semibold">{s.ecosystem}</h3>
          <Facts
            rows={[
              [t.lastUpdate, s.importedAt ? <RelativeTime value={s.importedAt} /> : t.never],
              [t.source, s.source ? `${sourceText[s.source] ?? s.source}${s.importedBy ? ` (${s.importedBy})` : ""}` : "—"],
              [t.records, s.advisoryCount.toLocaleString(tag)],
            ]}
          />
          {s.stale && s.importedAt && <p className="text-xs text-attention">{t.olderThan(ADVISORY_STALE_DAYS)}</p>}
          {s.lastError && (
            <p className="text-xs text-danger">
              {t.lastAttempt}{s.lastAttemptAt ? <> (<RelativeTime value={s.lastAttemptAt} />)</> : null}: {serverText(m, s.lastError, paramsOf(s, "lastErrorParams"))}
            </p>
          )}
        </div>
      ))}
      <p className="text-xs text-muted">
        {status.online
          ? t.onlineNote
          : t.offlineNote}
      </p>
      <form
        className="flex flex-col gap-2 border-t border-line-muted pt-3"
        aria-label={t.uploadForm}
        onSubmit={(e) => {
          e.preventDefault();
          upload();
        }}
      >
        <SelectField label={t.ecosystem} value={ecosystem} onChange={(e) => setEcosystem(e.target.value as Ecosystem)}>
          {ECOSYSTEMS.map((eco) => (
            <option key={eco} value={eco}>
              {eco}
            </option>
          ))}
        </SelectField>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-semibold">{t.archive}</span>
          <input type="file" accept=".zip,application/zip" className="text-sm" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </label>
        <div>
          <Button type="submit" size="sm" disabled={!file || busy || sending}>
            {sending ? t.uploading : t.upload}
          </Button>
        </div>
      </form>
      {notice && <Alert kind="success">{notice}</Alert>}
      {error && <Alert>{error}</Alert>}
    </OverviewCard>
  );
}

/** Open dependency alerts of every repository (ADMIN, AUDITOR; ADR-074 §7). */
export function SecuritySummaryCard() {
  const [summary, setSummary] = useState<SecuritySummary | null>(null);
  const t = useMessages().admin.dependencyAlerts;
  const { tag } = useLocale();
  useEffect(() => {
    api<SecuritySummary>(SUMMARY).then(setSummary, () => setSummary(null));
  }, []);
  if (!summary) return null;
  const critical = summary.items.reduce((n, i) => n + i.critical, 0);
  const high = summary.items.reduce((n, i) => n + i.high, 0);
  const tone: Tone = critical + high > 0 ? "danger" : summary.items.length > 0 ? "attention" : "success";
  const cell = (n: number, cls: string): ReactNode => (n > 0 ? <span className={cls}>{n}</span> : <span className="text-muted">0</span>);
  return (
    <OverviewCard title={t.title} tone={tone} badge={<Label tone={tone}>{summary.items.length > 0 ? t.repos(summary.items.length) : t.clean}</Label>}>
      <p className="text-sm text-muted">{t.scanned(summary.scanned.toLocaleString(tag))}</p>
      {summary.items.length > 0 && (
        <table className="w-full text-left text-sm" aria-label={t.table}>
          <thead className="text-xs text-muted">
            <tr>
              <th className="py-1 font-normal">{t.repo}</th>
              <th className="py-1 text-right font-normal">{t.critical}</th>
              <th className="py-1 text-right font-normal">{t.high}</th>
              <th className="py-1 text-right font-normal">{t.other}</th>
            </tr>
          </thead>
          <tbody>
            {summary.items.slice(0, 10).map((i) => (
              <tr key={i.repository} className="border-t border-line-muted">
                <td className="max-w-0 truncate py-1">
                  <Link href={securityHref(i.repository)} className="hover:text-accent hover:underline">
                    {i.repository}
                  </Link>
                </td>
                <td className="py-1 text-right tabular-nums">{cell(i.critical, "font-semibold text-danger")}</td>
                <td className="py-1 text-right tabular-nums">{cell(i.high, "text-danger")}</td>
                <td className="py-1 text-right tabular-nums">{cell(i.moderate + i.low + i.unknown, "text-attention")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {summary.items.length > 10 && <p className="text-xs text-muted">{t.more(summary.items.length - 10)}</p>}
    </OverviewCard>
  );
}
