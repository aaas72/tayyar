"use client";

import {
  ADVISORY_SEVERITIES,
  ADVISORY_STALE_DAYS,
  DISMISS_NOTE_MAX,
  DISMISS_REASONS,
  type AdvisorySeverity,
  type DismissReason,
  type SecurityAlert,
  type SecurityAlertList,
  type SecurityAlertState,
} from "@tayyar/shared";
import { useCallback, useEffect, useState } from "react";
import { AlertIcon, CheckCircleIcon, ShieldIcon } from "@/components/icons";
import { Alert, Box, BoxList, Button, EmptyState, Label, Pagination, RelativeTime, SelectField, TextArea } from "@/components/ui";
import { useMessages } from "@/i18n";
import { api } from "@/lib/api";
import { commitHref, shortOid } from "@/lib/repo";
import { DISMISS_REASON_TEXT, MANIFEST_ERROR_TEXT, osvHref, SEVERITY, securityApi, securityMessage, STATE_TEXT } from "@/lib/security";
import { serverText } from "@/lib/server-text";
import { fill } from "@/i18n/fill";
import { RepoHeader } from "../repo-header";
import { useRepo } from "../use-repo";

const STATES: SecurityAlertState[] = ["open", "dismissed", "fixed"];

/**
 * The security tab (ADR-074 §9): dependency alerts of the default
 * branch, most severe first. Maintainers dismiss with a reason and reopen.
 * Package names, versions and summaries come from lock files and the
 * advisory data: shown as text only.
 */
export function SecurityView() {
  const { info, repo, failure, reload } = useRepo();
  const t = useMessages().code.security;
  const [state, setState] = useState<SecurityAlertState>("open");
  const [severity, setSeverity] = useState<AdvisorySeverity | "">("");
  const [page, setPage] = useState(1);
  const [list, setList] = useState<SecurityAlertList | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    if (!repo) return;
    const q = new URLSearchParams({ state, page: String(page), ...(severity ? { severity } : {}) });
    api<SecurityAlertList>(`${securityApi(repo.fullName)}?${q}`).then(
      (l) => {
        setList(l);
        setError(null);
      },
      (err) => setError(securityMessage(err)),
    );
  }, [repo, state, severity, page]);
  useEffect(load, [load]);

  if (!info) return null;
  if (failure) return <Alert>{failure}</Alert>;
  if (!repo) return null;

  const changed = () => {
    load();
    reload();
  };
  const never = list?.database.every((d) => d.importedAt === null) ?? false;
  const stale = list?.database.some((d) => d.stale) ?? false;
  const noLockfile = list?.scan?.state === "ready" && list.scan.manifests.length === 0;

  return (
    <>
      <RepoHeader repo={repo} active="security" />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h3 className="text-lg font-semibold">{t.heading}</h3>
          <p className="text-sm text-muted">
            {fill(t.intro, { branch: <span className="font-mono">{repo.defaultBranch}</span> })}
          </p>
        </div>
        <div className="w-44">
          <SelectField
            label={t.severity}
            value={severity}
            onChange={(e) => {
              setSeverity(e.target.value as AdvisorySeverity | "");
              setPage(1);
            }}
          >
            <option value="">{t.all}</option>
            {ADVISORY_SEVERITIES.map((s) => (
              <option key={s} value={s}>
                {SEVERITY[s].text}
              </option>
            ))}
          </SelectField>
        </div>
      </div>
      {never && <Alert kind="warning">{t.never}</Alert>}
      {stale && <Alert kind="warning">{t.stale(ADVISORY_STALE_DAYS)}</Alert>}
      {error && <Alert>{error}</Alert>}
      {list && <ScanInfo fullName={repo.fullName} list={list} />}

      <div className="flex flex-wrap gap-2" role="group" aria-label={t.filter}>
        {STATES.map((s) => {
          const on = s === state;
          return (
            <button
              key={s}
              type="button"
              aria-pressed={on}
              onClick={() => {
                setState(s);
                setPage(1);
              }}
              className={`rounded-full border px-3 py-1 text-sm ${on ? "border-brand bg-brand-subtle font-semibold text-fg" : "border-line bg-canvas text-muted hover:text-fg"}`}
            >
              {STATE_TEXT[s]}
              {list && <span className="ml-1.5 text-xs text-muted">{list.counts[s]}</span>}
            </button>
          );
        })}
      </div>

      {list && list.items.length === 0 && (
        <Box>
          <EmptyState icon={<ShieldIcon size={24} />} title={state === "open" ? t.noOpen : state === "dismissed" ? t.noDismissed : t.noFixed}>
            {state === "open" && noLockfile && t.noLockfile}
          </EmptyState>
        </Box>
      )}
      {list && list.items.length > 0 && (
        <Box>
          <BoxList aria-label={t.alerts}>
            {list.items.map((a) => (
              <AlertRow key={a.id} fullName={repo.fullName} alert={a} canManage={list.viewer.canManage && !repo.isArchived} onChanged={changed} />
            ))}
          </BoxList>
        </Box>
      )}
      {list && list.total > list.pageSize && <Pagination page={list.page} pages={Math.ceil(list.total / list.pageSize)} onPage={setPage} />}
    </>
  );
}

function ScanInfo({ fullName, list }: { fullName: string; list: SecurityAlertList }) {
  const messages = useMessages();
  const t = messages.code.security;
  const scan = list.scan;
  if (!scan) return <p className="text-sm text-muted">{t.notScanned}</p>;
  const skipped = scan.manifests.filter((m) => m.error !== null);
  return (
    <div className="flex flex-col gap-2 text-sm text-muted">
      <p>
        {scan.state === "queued" || scan.state === "running" ? t.scanning : ""}
        {scan.state === "failed" && <span className="text-danger">{t.scanFailed(serverText(messages, scan.error ?? ""))}</span>}
        {scan.scannedAt && (
          <>
            {fill(t.lastScan, { time: <RelativeTime value={scan.scannedAt} /> })}
            {scan.commit && (
              <>
                {" "}
                (
                <a href={commitHref(fullName, scan.commit)} className="font-mono text-accent hover:underline">
                  {shortOid(scan.commit)}
                </a>
                )
              </>
            )}
            {t.lockfiles(scan.manifests.length)}
          </>
        )}
      </p>
      {skipped.length > 0 && (
        <ul className="list-disc pl-5" aria-label={t.unreadable}>
          {skipped.map((m) => (
            <li key={m.path}>
              <span className="font-mono">{m.path}</span>: {MANIFEST_ERROR_TEXT[m.error ?? ""] ?? m.error}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function AlertRow({ fullName, alert, canManage, onChanged }: { fullName: string; alert: SecurityAlert; canManage: boolean; onChanged: () => void }) {
  const t = useMessages().code.security;
  const [dismissing, setDismissing] = useState(false);
  const [reason, setReason] = useState<DismissReason>("not_used");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const look = SEVERITY[alert.severity];
  const ids = [alert.advisory.id, ...alert.advisory.aliases];

  const send = async (action: "dismiss" | "reopen") => {
    setBusy(true);
    setError(null);
    try {
      await api(`${securityApi(fullName)}/${alert.id}/${action}`, {
        method: "POST",
        body: action === "dismiss" ? { dismissedReason: reason, ...(note.trim() ? { note: note.trim() } : {}) } : {},
      });
      setDismissing(false);
      onChanged();
    } catch (err) {
      setError(securityMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="flex flex-col gap-2 px-4 py-3 text-sm">
      <div className="flex flex-wrap items-start gap-3">
        <span className="mt-0.5">{alert.state === "fixed" ? <CheckCircleIcon className="text-success" /> : <AlertIcon className={look.tone === "danger" ? "text-danger" : "text-attention"} />}</span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <Label tone={look.tone}>{look.text}</Label>
            {alert.advisory.malicious && <Label tone="danger">{t.malicious}</Label>}
            <span className="font-mono font-semibold break-all">{alert.packageName}</span>
            <span className="text-muted">
              <span className="font-mono">{alert.versions.join(", ")}</span>
              {" → "}
              {alert.fixedVersion ? <span className="font-mono text-success">{alert.fixedVersion}</span> : <span>{t.noFix}</span>}
            </span>
          </div>
          {alert.advisory.summary && <p className="break-words">{alert.advisory.summary}</p>}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
            {ids.map((id) => {
              const href = osvHref(id);
              return href ? (
                <a key={id} href={href} target="_blank" rel="noopener noreferrer" className="font-mono text-accent hover:underline">
                  {id}
                </a>
              ) : (
                <span key={id} className="font-mono">
                  {id}
                </span>
              );
            })}
            <span aria-hidden>·</span>
            <span className="font-mono break-all">{alert.manifestPath}</span>
            <span aria-hidden>·</span>
            <span>{fill(t.firstSeen, { time: <RelativeTime value={alert.createdAt} /> })}</span>
            {alert.fixedAt && (
              <span>{fill(t.fixed, { time: <RelativeTime value={alert.fixedAt} /> })}</span>
            )}
          </div>
          {alert.dismissed && (
            <p className="text-xs text-muted">
              {fill(t.dismissedBy, { name: alert.dismissed.by, reason: DISMISS_REASON_TEXT[alert.dismissed.reason], time: <RelativeTime value={alert.dismissed.at} /> })}
              {alert.dismissed.note && <span className="mt-1 block whitespace-pre-wrap break-words text-fg">{alert.dismissed.note}</span>}
            </p>
          )}
        </div>
        {canManage && alert.state === "open" && !dismissing && (
          <Button variant="secondary" size="sm" onClick={() => setDismissing(true)}>
            {t.dismiss}
          </Button>
        )}
        {canManage && alert.state === "dismissed" && (
          <Button variant="secondary" size="sm" disabled={busy} onClick={() => void send("reopen")}>
            {t.reopen}
          </Button>
        )}
      </div>
      {dismissing && (
        <form
          className="ml-7 flex max-w-xl flex-col gap-3 rounded-md border border-line bg-subtle p-3"
          aria-label={t.dismissForm(alert.packageName)}
          onSubmit={(e) => {
            e.preventDefault();
            void send("dismiss");
          }}
        >
          <SelectField label={t.reason} value={reason} onChange={(e) => setReason(e.target.value as DismissReason)}>
            {DISMISS_REASONS.map((r) => (
              <option key={r} value={r}>
                {DISMISS_REASON_TEXT[r]}
              </option>
            ))}
          </SelectField>
          <TextArea label={t.note} value={note} maxLength={DISMISS_NOTE_MAX} rows={2} onChange={(e) => setNote(e.target.value)} />
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={busy}>
              {t.dismissSubmit}
            </Button>
            <Button type="button" variant="invisible" size="sm" onClick={() => setDismissing(false)}>
              {t.cancel}
            </Button>
          </div>
        </form>
      )}
      {error && <Alert>{error}</Alert>}
    </li>
  );
}
