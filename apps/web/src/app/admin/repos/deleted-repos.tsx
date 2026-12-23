"use client";

import { ADMIN_REPO_PATHS, type DeletedRepository, type Repository } from "@tayyar/shared";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Card } from "@/components/ui";
import { api, messageFor } from "@/lib/api";
import { repoHref } from "@/lib/repo";
import { useRequireSession } from "@/lib/session";
import { useLocale, useMessages } from "@/i18n";

/** Trash (ADR-039 §2): ADMIN restores with a reason until the job purges after 30 days. */
export function DeletedRepos() {
  const info = useRequireSession({ roles: ["ADMIN"] });
  const [items, setItems] = useState<DeletedRepository[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [restored, setRestored] = useState<Repository | null>(null);
  const [busy, setBusy] = useState(false);
  const t = useMessages().admin.trash;
  const { tag } = useLocale();

  const load = useCallback(() => {
    api<DeletedRepository[]>(ADMIN_REPO_PATHS.deleted).then(setItems, (err) => setError(messageFor(err)));
  }, []);

  useEffect(() => {
    if (info) load();
  }, [info, load]);

  if (!info) return null;

  async function restore(item: DeletedRepository) {
    const reason = window.prompt(t.restorePrompt(item.fullName));
    if (reason === null) return;
    setBusy(true);
    setError(null);
    setRestored(null);
    try {
      setRestored(await api<Repository>(`${ADMIN_REPO_PATHS.admin}/${item.id}/restore`, { method: "POST", body: { reason } }));
      load();
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  const date = (iso: string) => new Date(iso).toLocaleString(tag);
  return (
    <>
      {error && <Alert>{error}</Alert>}
      {restored && (
        <Alert kind="success">
          {t.restored}{" "}
          <Link href={repoHref(restored.fullName)} className="underline">
            {restored.fullName}
          </Link>
        </Alert>
      )}
      <Card title={t.title} description={t.description}>
        {items && items.length === 0 && <p className="text-sm text-muted">{t.empty}</p>}
        {items && items.length > 0 && (
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-muted">
              <tr>
                <th className="py-2">{t.repo}</th>
                <th>{t.deleted}</th>
                <th>{t.purge}</th>
                <th />
              </tr>
            </thead>
            <tbody className="divide-y divide-line-muted">
              {items.map((r) => (
                <tr key={r.id} data-testid={`deleted-${r.fullName}`}>
                  <td className="py-2">
                    <span className="font-mono">{r.fullName}</span>
                    {r.description && <span className="block text-xs text-muted">{r.description}</span>}
                  </td>
                  <td className="text-xs">{date(r.deletedAt)}</td>
                  <td className="text-xs">{date(r.purgeAfter)}</td>
                  <td className="text-right">
                    <Button type="button" variant="secondary" disabled={busy} onClick={() => restore(r)}>
                      {t.restore}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
