"use client";

import { ADMIN_PATHS, isValidImagePattern, type CiAdminStatus } from "@tayyar/shared";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ServerIcon } from "@/components/icons";
import { Alert, Box, BoxHeader, Button, Card, Field, Label, RelativeTime } from "@/components/ui";
import { api } from "@/lib/api";
import { ciMessage } from "@/lib/ci";
import { useRequireSession } from "@/lib/session";
import { useMessages } from "@/i18n";

const ROLES = ["ADMIN", "AUDITOR"] as const;
const REFRESH_MS = 10_000;

/**
 * CI administration (ADR-060 §5-7): runners and the queue for ADMIN and
 * AUDITOR; only ADMIN changes the image allow-list (audited).
 */
export function CiAdminView() {
  const info = useRequireSession({ roles: [...ROLES] });
  const [status, setStatus] = useState<CiAdminStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const t = useMessages().admin.ci;

  const load = useCallback(() => {
    api<CiAdminStatus>(ADMIN_PATHS.ci).then(setStatus, (err) => setError(ciMessage(err)));
  }, []);
  useEffect(() => {
    if (!info) return;
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => clearInterval(timer);
  }, [info, load]);

  if (!info) return null;
  const admin = info.user.systemRole === "ADMIN";

  async function run(action: () => Promise<unknown>, done: string): Promise<boolean> {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      setNotice(done);
      load();
      return true;
    } catch (err) {
      setError(ciMessage(err));
      return false;
    } finally {
      setBusy(false);
    }
  }

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    const pattern = String(form.get("pattern") ?? "").trim();
    const note = String(form.get("note") ?? "").trim();
    if (!isValidImagePattern(pattern)) {
      setError(t.invalidPattern);
      return;
    }
    void run(() => api(`${ADMIN_PATHS.ci}/images`, { method: "POST", body: { pattern, note } }), t.added(pattern)).then((ok) => ok && formEl.reset());
  }

  function remove(id: string, pattern: string) {
    if (!window.confirm(t.confirmRemove(pattern))) return;
    void run(() => api(`${ADMIN_PATHS.ci}/images/${id}`, { method: "DELETE" }), t.removed(pattern));
  }

  return (
    <div className="flex flex-col gap-6">
      {error && <Alert>{error}</Alert>}
      {notice && <Alert kind="success">{notice}</Alert>}
      {status && !status.runnerTokenConfigured && (
        <Alert kind="warning">
          {t.runnerTokenBefore}
          <code className="font-mono">ci_runner_token</code>
          {t.runnerTokenAfter}
        </Alert>
      )}
      {status && (
        <Box aria-label={t.runners}>
          <BoxHeader>
            <span className="font-semibold">{t.runners}</span>
            <span className="ml-auto text-muted">
              {t.queue(status.queued, status.running)}
            </span>
          </BoxHeader>
          {status.runners.length === 0 ? (
            <p className="px-4 py-3 text-sm text-muted">{t.noRunners}</p>
          ) : (
            <ul className="divide-y divide-line-muted text-sm">
              {status.runners.map((r) => (
                <li key={r.name} className="flex flex-wrap items-center gap-3 px-4 py-2.5">
                  <ServerIcon className="text-muted" />
                  <span className="font-mono font-medium">{r.name}</span>
                  {r.online ? <Label tone="success">{t.online}</Label> : <Label tone="danger">{t.offline}</Label>}
                  <span className="flex-1 text-xs text-muted">
                    {t.runnerMeta(r.version, r.maxJobs)} <RelativeTime value={r.lastSeenAt} />
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Box>
      )}
      {status && (
        <Card
          title={t.images}
          description={t.imagesDescription}
        >
          <ul className="divide-y divide-line-muted rounded-md border border-line text-sm" aria-label={t.imageList}>
            {status.images.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center gap-3 px-3 py-2">
                <span className="font-mono font-medium">{i.pattern}</span>
                <span className="flex-1 text-xs text-muted">
                  {i.note && <>{i.note} · </>}
                  {i.createdBy ? (
                    <>
                      {t.addedBy(i.createdBy.username)} <RelativeTime value={i.createdAt} />
                    </>
                  ) : (
                    t.builtIn
                  )}
                </span>
                {admin && (
                  <Button type="button" size="sm" variant="outline-danger" disabled={busy} onClick={() => remove(i.id, i.pattern)}>
                    {t.remove}
                  </Button>
                )}
              </li>
            ))}
            {status.images.length === 0 && <li className="px-3 py-2 text-muted">{t.emptyList}</li>}
          </ul>
          {admin && (
            <form onSubmit={add} className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end" aria-label={t.addForm}>
              <Field label={t.pattern} name="pattern" placeholder="python:3.13*" required spellCheck={false} />
              <Field label={t.note} name="note" placeholder={t.optional} maxLength={200} />
              <Button type="submit" disabled={busy}>
                {t.add}
              </Button>
            </form>
          )}
        </Card>
      )}
    </div>
  );
}
