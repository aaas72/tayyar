"use client";

import { SSH_KEY_MAX_PER_USER, SSH_KEY_PATHS, type SshKey } from "@tayyar/shared";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Alert, Button, Card, Field, inputClass } from "@/components/ui";
import { api, messageFor } from "@/lib/api";
import { formatDate } from "@/lib/repo";
import { useRequireSession } from "@/lib/session";
import { useMessages } from "@/i18n";

/**
 * SSH keys for git clone/fetch/push over SSH (ADR-040 §2). Only the public
 * key is sent; the API parses it and shows the fingerprint as ssh-keygen does.
 */
export function SshKeysSettings() {
  const info = useRequireSession();
  const [keys, setKeys] = useState<SshKey[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const t = useMessages().settings.account;

  const load = useCallback(() => {
    api<SshKey[]>(SSH_KEY_PATHS.keys).then(setKeys, (err) => setError(messageFor(err)));
  }, []);
  useEffect(() => {
    if (info) load();
  }, [info, load]);

  if (!info) return null;

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const key = await api<SshKey>(SSH_KEY_PATHS.keys, {
        method: "POST",
        body: { title: String(form.get("title") ?? "").trim(), key: String(form.get("key") ?? "").trim() },
      });
      formEl.reset();
      setNotice(t.keyAdded(key.title, key.fingerprint));
      load();
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove(key: SshKey) {
    if (!window.confirm(t.confirmDeleteKey(key.title))) return;
    setError(null);
    setNotice(null);
    try {
      await api(`${SSH_KEY_PATHS.keys}/${key.id}`, { method: "DELETE" });
      load();
    } catch (err) {
      setError(messageFor(err));
    }
  }

  return (
    <>
      <Card
        title={t.addKey}
        description={
          <>
            {t.addKeyBefore} <code>~/.ssh/id_ed25519.pub</code>
            {t.addKeyMiddle} <code>ssh-keygen -t ed25519</code>
            {t.addKeyAfter}
          </>
        }
      >
        <form onSubmit={add} className="flex flex-col gap-3" aria-label={t.addKey}>
          <Field label={t.keyTitle} name="title" required maxLength={100} placeholder={t.keyTitlePlaceholder} />
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">{t.publicKey}</span>
            <textarea
              name="key"
              required
              rows={4}
              maxLength={16384}
              spellCheck={false}
              placeholder={t.publicKeyPlaceholder}
              className={`${inputClass} font-mono text-xs`}
            />
          </label>
          <div>
            <Button type="submit" disabled={busy || (keys?.length ?? 0) >= SSH_KEY_MAX_PER_USER}>
              {t.add}
            </Button>
          </div>
        </form>
      </Card>
      {error && <Alert>{error}</Alert>}
      {notice && <Alert kind="success">{notice}</Alert>}
      <Card title={t.yourKeys}>
        {keys && keys.length === 0 && <p className="text-sm text-muted">{t.noKeys}</p>}
        <ul className="flex flex-col divide-y divide-line-muted text-sm">
          {keys?.map((k) => (
            <li key={k.id} className="flex items-center justify-between gap-4 py-2">
              <span className="min-w-0">
                <span className="font-medium">{k.title}</span>{" "}
                <span className="text-xs text-muted">
                  {k.keyType}
                  {k.bits ? ` ${k.bits}` : ""}
                </span>
                <code className="block truncate text-xs">{k.fingerprint}</code>
                <span className="block text-xs text-muted">
                  {t.keyMeta(formatDate(k.createdAt), k.lastUsedAt ? formatDate(k.lastUsedAt) : null)}
                </span>
              </span>
              <Button type="button" variant="secondary" onClick={() => remove(k)}>
                {t.delete}
              </Button>
            </li>
          ))}
        </ul>
      </Card>
    </>
  );
}
