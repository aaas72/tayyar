"use client";

import { CI_SECRET_MAX_BYTES, CiSecretNameSchema, type CiSecretList, type Repository } from "@tayyar/shared";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { KeyIcon } from "@/components/icons";
import { Alert, Button, Card, Field, RelativeTime, TextArea } from "@/components/ui";
import { api } from "@/lib/api";
import { ciApi, ciMessage } from "@/lib/ci";
import { issueText } from "@/lib/validation";
import { useMessages } from "@/i18n";

/**
 * CI secrets (ADR-060 §8): write-only. The value goes in once, is stored
 * encrypted and reaches jobs as an environment variable; the page only
 * ever shows names. Changing a value replaces it.
 */
export function CiSecrets({ repo }: { repo: Repository }) {
  const base = `${ciApi(repo.fullName)}/secrets`;
  const [list, setList] = useState<CiSecretList | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const readOnly = repo.isArchived;
  const t = useMessages().settings.ciSecrets;

  const load = useCallback(() => {
    api<CiSecretList>(base).then(setList, (err) => setError(ciMessage(err)));
  }, [base]);
  useEffect(load, [load]);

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

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    const name = editing ?? String(form.get("name") ?? "").trim();
    const value = String(form.get("value") ?? "");
    const parsed = CiSecretNameSchema.safeParse(name);
    if (!parsed.success) {
      setError(issueText(parsed.error, t.invalidName));
      return;
    }
    if (!value) {
      setError(t.emptyValue);
      return;
    }
    if (new TextEncoder().encode(value).length > CI_SECRET_MAX_BYTES) {
      setError(t.tooLong(CI_SECRET_MAX_BYTES / 1024));
      return;
    }
    const existed = list?.items.some((s) => s.name === name) ?? false;
    void run(() => api(`${base}/${name}`, { method: "PUT", body: { value } }), existed ? t.updated(name) : t.added(name)).then((ok) => {
      if (ok) {
        formEl.reset();
        setEditing(null);
      }
    });
  }

  function remove(name: string) {
    if (!window.confirm(t.confirmDelete(name))) return;
    void run(() => api(`${base}/${name}`, { method: "DELETE" }), t.deleted(name));
  }

  const full = list ? list.items.length >= list.max : false;
  const [newValueBefore, newValueAfter] = t.newValueFor.split("{name}");
  return (
    <Card
      title={t.title}
      description={
        <>
          {t.descriptionBefore} <code className="font-mono">$API_KEY</code>
          {t.descriptionMiddle} <code className="font-mono">***</code>
          {t.descriptionAfter}
        </>
      }
    >
      {error && <Alert>{error}</Alert>}
      {notice && <Alert kind="success">{notice}</Alert>}
      {list && list.items.length === 0 && <p className="text-sm text-muted">{t.none}</p>}
      {list && list.items.length > 0 && (
        <ul className="divide-y divide-line-muted rounded-md border border-line text-sm" aria-label={t.list}>
          {list.items.map((s) => (
            <li key={s.name} className="flex flex-wrap items-center gap-3 px-3 py-2">
              <KeyIcon className="text-muted" />
              <span className="font-mono font-medium">{s.name}</span>
              <span className="flex-1 text-xs text-muted">
                {t.updatedBy(s.updatedBy.username)} <RelativeTime value={s.updatedAt} />
              </span>
              {!readOnly && (
                <span className="flex gap-2">
                  <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => setEditing(s.name)}>
                    {t.change}
                  </Button>
                  <Button type="button" size="sm" variant="outline-danger" disabled={busy} onClick={() => remove(s.name)}>
                    {t.delete}
                  </Button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {!readOnly && (editing || !full) && (
        <form onSubmit={save} className="flex flex-col gap-3" aria-label={editing ? t.changeForm(editing) : t.add} autoComplete="off">
          {editing ? (
            <p className="text-sm">
              {newValueBefore}
              <span className="font-mono font-semibold">{editing}</span>
              {newValueAfter}
            </p>
          ) : (
            <Field label={t.name} name="name" placeholder="API_KEY" hint={t.nameHint} required spellCheck={false} />
          )}
          <TextArea label={t.value} name="value" required spellCheck={false} autoComplete="off" className="font-mono" />
          <div className="flex gap-2">
            <Button type="submit" disabled={busy}>
              {editing ? t.changeValue : t.add}
            </Button>
            {editing && (
              <Button type="button" variant="invisible" onClick={() => setEditing(null)}>
                {t.cancel}
              </Button>
            )}
          </div>
        </form>
      )}
      {full && !editing && <p className="text-xs text-muted">{t.max(list!.max)}</p>}
    </Card>
  );
}
