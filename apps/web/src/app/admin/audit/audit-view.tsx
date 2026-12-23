"use client";

import { ADMIN_PATHS, AUDIT_EXPORT_MAX_ROWS, type AuditChainStatus, type AuditLogEntry, type AuditLogPage, type AuditVerifyResult } from "@tayyar/shared";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { DownloadIcon, LockIcon } from "@/components/icons";
import { Alert, Box, BoxHeader, Button, buttonClass, Card, Field, RelativeTime } from "@/components/ui";
import { api, messageFor } from "@/lib/api";
import { useRequireSession } from "@/lib/session";
import { useLocale, useMessages, type Messages } from "@/i18n";

const ROLES = ["ADMIN", "AUDITOR"] as const;

export interface AuditFilters {
  action: string;
  actor: string;
  repository: string;
  from: string;
  to: string;
}
export const EMPTY_FILTERS: AuditFilters = { action: "", actor: "", repository: "", from: "", to: "" };

/** Query string of the non-empty filters (the API validates them again). */
export function filterQuery(f: AuditFilters, extra: Record<string, string> = {}): string {
  const params = new URLSearchParams(extra);
  for (const [k, v] of Object.entries(f)) if (v.trim()) params.set(k, v.trim());
  return params.toString();
}

type AuditTexts = Messages["admin"]["audit"];
const actorType = (t: AuditTexts): Record<string, string> => ({ USER: t.actorUser, SYSTEM: t.actorSystem, ANONYMOUS: t.actorAnonymous });

/** Audit trail for ADMIN and AUDITOR (ADR-049 §7). Everything shown is plain text. */
export function AuditView() {
  const info = useRequireSession({ roles: [...ROLES] });
  const [filters, setFilters] = useState<AuditFilters>(EMPTY_FILTERS);
  const [items, setItems] = useState<AuditLogEntry[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const t = useMessages().admin.audit;
  const { tag } = useLocale();

  // No synchronous state change here: the first load runs inside an effect.
  const load = useCallback((f: AuditFilters, before?: string) => {
    return api<AuditLogPage>(`${ADMIN_PATHS.auditLogs}?${filterQuery(f, before ? { before } : {})}`)
      .then(
        (page) => {
          setItems((old) => (before && old ? [...old, ...page.items] : page.items));
          setNext(page.nextBefore);
        },
        (err) => setError(messageFor(err)),
      )
      .finally(() => setBusy(false));
  }, []);

  useEffect(() => {
    if (info) load(EMPTY_FILTERS);
  }, [info, load]);

  if (!info) return null;

  function reload(f: AuditFilters, before?: string) {
    setBusy(true);
    setError(null);
    void load(f, before);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const f = Object.fromEntries(Object.keys(EMPTY_FILTERS).map((k) => [k, String(data.get(k) ?? "")])) as unknown as AuditFilters;
    setFilters(f);
    reload(f);
  }

  function reset() {
    setFilters(EMPTY_FILTERS);
    reload(EMPTY_FILTERS);
  }

  return (
    <div className="flex flex-col gap-6">
      <ChainCard />
      <Card title={t.filter} description={t.filterDescription}>
        <form key={filterQuery(filters)} onSubmit={submit} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-label={t.filterForm}>
          <Field label={t.action} name="action" defaultValue={filters.action} placeholder={t.actionPlaceholder} />
          <Field label={t.username} name="actor" defaultValue={filters.actor} placeholder={t.usernamePlaceholder} />
          <Field label={t.repo} name="repository" defaultValue={filters.repository} placeholder={t.repoPlaceholder} />
          <Field label={t.from} name="from" type="date" defaultValue={filters.from} />
          <Field label={t.to} name="to" type="date" defaultValue={filters.to} />
          <div className="flex items-end gap-2">
            <Button type="submit" disabled={busy}>
              {t.apply}
            </Button>
            <Button type="button" variant="secondary" disabled={busy} onClick={reset}>
              {t.clear}
            </Button>
          </div>
        </form>
      </Card>

      {error && <Alert>{error}</Alert>}

      <Box>
        <BoxHeader className="justify-between">
          <span className="font-semibold">{t.entries}{items ? ` (${items.length}${next ? "+" : ""})` : ""}</span>
          <span className="flex flex-wrap gap-2">
            {/* a plain link: a file download, not a page (no client-side navigation or prefetch) */}
            <a className={buttonClass("secondary", "sm")} href={`${ADMIN_PATHS.auditLogs}/export?${filterQuery(filters, { format: "csv" })}`} download>
              <DownloadIcon /> CSV
            </a>
            {/* a plain link: a file download, not a page (no client-side navigation or prefetch) */}
            <a className={buttonClass("secondary", "sm")} href={`${ADMIN_PATHS.auditLogs}/export?${filterQuery(filters, { format: "ndjson" })}`} download>
              <DownloadIcon /> NDJSON
            </a>
          </span>
        </BoxHeader>
        <p className="border-b border-line-muted px-4 py-2 text-xs text-muted">
          {t.exportNote(AUDIT_EXPORT_MAX_ROWS.toLocaleString(tag))}
        </p>
        {items && items.length === 0 && <p className="px-4 py-6 text-sm text-muted">{t.noEntries}</p>}
        {items && items.length > 0 && (
          <ul className="divide-y divide-line-muted">
            {items.map((e) => (
              <AuditRow key={e.seq} entry={e} />
            ))}
          </ul>
        )}
        {next && (
          <div className="border-t border-line-muted px-4 py-3">
            <Button type="button" variant="secondary" disabled={busy} onClick={() => reload(filters, next)}>
              {t.older}
            </Button>
          </div>
        )}
      </Box>
    </div>
  );
}

/** One record; the details open in place. Metadata is printed as JSON text, never as HTML. */
export function AuditRow({ entry: e }: { entry: AuditLogEntry }) {
  const t = useMessages().admin.audit;
  const { tag } = useLocale();
  const date = (iso: string) => new Date(iso).toLocaleString(tag);
  const ACTOR_TYPE = actorType(t);
  const actor = e.actorUsername ?? ACTOR_TYPE[e.actorType] ?? e.actorType;
  return (
    <li>
      <details className="group">
        <summary className="grid cursor-pointer list-none grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 px-4 py-2.5 text-sm hover:bg-subtle sm:grid-cols-[11rem_minmax(0,14rem)_minmax(0,1fr)_auto]">
          <span className="text-xs text-muted sm:text-sm">
            <RelativeTime value={e.occurredAt} />
          </span>
          <span className="row-start-2 truncate sm:row-start-auto" title={actor}>
            {actor}
          </span>
          <span className="row-start-3 flex min-w-0 items-center gap-2 sm:row-start-auto">
            <code className="truncate font-mono text-xs">{e.action}</code>
            {e.adminOverride && <span className="rounded-full border border-attention-emphasis/50 px-1.5 text-xs text-attention">{t.adminOverride}</span>}
          </span>
          <span className="col-start-2 row-span-3 row-start-1 text-muted sm:col-start-auto sm:row-span-1 sm:row-start-auto" title={e.sealed ? t.sealed : t.notSealed}>
            {e.sealed ? <LockIcon /> : <span className="text-xs">{t.pending}</span>}
          </span>
        </summary>
        <dl className="grid gap-x-4 gap-y-1 bg-subtle px-4 py-3 text-xs sm:grid-cols-[9rem_minmax(0,1fr)]">
          <Detail term={t.seq}>{e.seq}</Detail>
          <Detail term={t.time}>{date(e.occurredAt)}</Detail>
          <Detail term={t.actor}>
            {ACTOR_TYPE[e.actorType] ?? e.actorType}
            {e.actorUsername ? ` · ${e.actorUsername}` : ""}
            {e.actorId ? ` · ${e.actorId}` : ""}
          </Detail>
          <Detail term={t.target}>{e.targetType ? `${e.targetType} · ${e.targetId ?? "-"}` : "-"}</Detail>
          <Detail term={t.repoOrNamespace}>{e.repositoryId ?? e.namespaceId ?? "-"}</Detail>
          <Detail term={t.ip}>{e.ip ?? "-"}</Detail>
          <Detail term={t.userAgent}>{e.userAgent ?? "-"}</Detail>
          <Detail term={t.requestId}>{e.requestId ?? "-"}</Detail>
          <dt className="font-semibold text-muted">{t.details}</dt>
          <dd>
            <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-md border border-line bg-canvas p-2 font-mono">{JSON.stringify(e.metadata ?? null, null, 2)}</pre>
          </dd>
        </dl>
      </details>
    </li>
  );
}

function Detail({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="font-semibold text-muted">{term}</dt>
      <dd className="break-all font-mono">{children}</dd>
    </>
  );
}

/** Hash chain state and "verify now" (ADR-049 §3–5). */
export function ChainCard() {
  const [status, setStatus] = useState<AuditChainStatus | null>(null);
  const [result, setResult] = useState<AuditVerifyResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const t = useMessages().admin.audit;
  const { tag } = useLocale();

  const load = useCallback(() => {
    api<AuditChainStatus>(`${ADMIN_PATHS.auditLogs}/chain`).then(setStatus, (err) => setError(messageFor(err)));
  }, []);
  useEffect(load, [load]);

  async function verify() {
    setBusy(true);
    setError(null);
    try {
      setResult(await api<AuditVerifyResult>(`${ADMIN_PATHS.auditLogs}/verify`, { method: "POST" }));
      load();
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  const last = status?.lastVerification;
  return (
    <Card
      title={t.chain}
      description={t.chainDescription}
      actions={
        <Button type="button" variant="secondary" disabled={busy || !status} onClick={verify}>
          {busy ? t.verifying : t.verifyNow}
        </Button>
      }
    >
      {error && <Alert>{error}</Alert>}
      {status && (
        <dl className="grid grid-cols-2 gap-4 text-sm lg:grid-cols-4">
          <Stat term={t.lastSeal}>{status.lastSealedAt ? <RelativeTime value={status.lastSealedAt} /> : t.notYet}</Stat>
          <Stat term={t.unsealed}>{t.unsealedCount(status.unsealed.toLocaleString(tag))}</Stat>
          <Stat term={t.lastVerify}>
            {last ? (
              <span className={last.ok ? "text-success" : "text-danger"}>
                {last.ok ? t.clean : t.problem} · <RelativeTime value={last.at} />
              </span>
            ) : (
              t.notYet
            )}
          </Stat>
          <Stat term={t.anchorFile}>{status.anchorFileConfigured ? t.configured : t.notConfigured}</Stat>
        </dl>
      )}
      {status && !status.anchorFileConfigured && (
        <Alert kind="warning">
          {t.anchorMissing}
        </Alert>
      )}
      {result && <VerifyResultView result={result} />}
    </Card>
  );
}

function Stat({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted">{term}</dt>
      <dd className="font-semibold">{children}</dd>
    </div>
  );
}

export function VerifyResultView({ result: r }: { result: AuditVerifyResult }) {
  const t = useMessages().admin.audit;
  const { tag } = useLocale();
  const REASONS: Record<string, string> = { hash_mismatch: t.hashMismatch };
  if (r.ok)
    return (
      <Alert kind="success">
        {t.chainOk(r.checked.toLocaleString(tag), r.anchors.configured ? r.anchors.checked : null)}
      </Alert>
    );
  return (
    <Alert>
      <p className="font-semibold">{t.chainBroken}</p>
      <ul className="mt-1 list-disc pl-5">
        {r.firstBadSeq && (
          <li>{t.firstBad(String(r.firstBadSeq), String((r.reason && REASONS[r.reason]) ?? r.reason))}</li>
        )}
        {r.late > 0 && <li>{t.late(r.late)}</li>}
        {r.anchors.unreadable && <li>{t.anchorUnreadable}</li>}
        {r.anchors.findings.map((f) => (
          <li key={`${f.seq}-${f.problem}`}>
            {f.problem === "missing" ? t.anchorMissingEntry(String(f.seq)) : t.anchorMismatch(String(f.seq))}
          </li>
        ))}
      </ul>
    </Alert>
  );
}
