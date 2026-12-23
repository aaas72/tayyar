"use client";

import {
  AUTH_PATHS,
  MFA_PATHS,
  PAT_PATHS,
  PASSWORD_MIN_LENGTH,
  type CreatePatResponse,
  type Pat,
  type RecoveryCodesResponse,
  type SessionInfo,
  type SessionListItem,
} from "@tayyar/shared";
import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { RecoveryCodes } from "@/components/recovery-codes";
import { Alert, Button, buttonClass, Card, Field, OneTimeSecret, inputClass } from "@/components/ui";
import { ConnectComputer } from "@/components/connect-computer";
import { api, messageFor } from "@/lib/api";
import { useRequireSession, useSession } from "@/lib/session";
import { useLocale, useMessages } from "@/i18n";

/** Date and time in the interface language; a dash when there is none. */
function useFormatDate() {
  const { tag } = useLocale();
  return (iso: string | null) => (iso ? new Date(iso).toLocaleString(tag) : "–");
}

export function SecuritySettings() {
  const info = useRequireSession();
  const t = useMessages().settings.account;
  if (!info) return null;
  return (
    <>
      <PasswordSection info={info} />
      {info.user.mfaAvailable && <MfaSection info={info} />}
      <SessionsSection />
      <div id="bilgisayar" className="scroll-mt-20">
        <Card title={t.connectComputer} description={t.connectComputerDescription}>
          <ConnectComputer />
        </Card>
      </div>
      <TokensSection />
    </>
  );
}

function PasswordSection({ info }: { info: SessionInfo }) {
  const { refresh } = useSession();
  const [message, setMessage] = useState<{ kind: "error" | "success"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const t = useMessages().settings.account;

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    const newPassword = String(form.get("newPassword") ?? "");
    if (newPassword !== String(form.get("confirm") ?? "")) {
      setMessage({ kind: "error", text: t.passwordsDiffer });
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      await api(AUTH_PATHS.passwordChange, {
        method: "POST",
        body: {
          currentPassword: String(form.get("currentPassword") ?? ""),
          newPassword,
          ...(info.user.mfaEnabled ? { code: String(form.get("code") ?? "") } : {}),
        },
      });
      formEl.reset();
      await refresh(); // rotated session: new CSRF token
      setMessage({ kind: "success", text: t.passwordChanged });
    } catch (err) {
      setMessage({ kind: "error", text: messageFor(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title={t.password} description={t.passwordDescription}>
      <form method="post" onSubmit={onSubmit} className="flex flex-col gap-4" aria-label={t.changePasswordForm}>
        <Field label={t.currentPassword} name="currentPassword" type="password" autoComplete="current-password" required maxLength={128} />
        <Field label={t.newPassword} name="newPassword" type="password" autoComplete="new-password" required maxLength={128} hint={t.newPasswordHint(PASSWORD_MIN_LENGTH)} />
        <Field label={t.repeatPassword} name="confirm" type="password" autoComplete="new-password" required maxLength={128} />
        {info.user.mfaEnabled && (
          <Field label={t.code} name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} required />
        )}
        {message && <Alert kind={message.kind}>{message.text}</Alert>}
        <Button type="submit" disabled={busy}>
          {t.changePassword}
        </Button>
      </form>
    </Card>
  );
}

function MfaSection({ info }: { info: SessionInfo }) {
  const { refresh } = useSession();
  const [error, setError] = useState<string | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const t = useMessages().settings.account;
  const mandatory = info.user.mfaRequired;

  async function submit(event: FormEvent<HTMLFormElement>, action: "disable" | "regenerate") {
    event.preventDefault();
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    const body = { password: String(form.get("password") ?? ""), code: String(form.get("code") ?? "") };
    setBusy(true);
    setError(null);
    try {
      if (action === "disable") {
        await api(MFA_PATHS.totpDisable, { method: "POST", body });
        await refresh();
      } else {
        const res = await api<RecoveryCodesResponse>(MFA_PATHS.recoveryCodes, { method: "POST", body });
        setCodes(res.recoveryCodes);
      }
      formEl.reset();
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  if (!info.user.mfaEnabled) {
    return (
      <Card title={t.mfa} description={t.mfaOff}>
        <Link href="/mfa-setup" className={buttonClass("primary", "md", "self-start")}>
          {t.enable}
        </Link>
      </Card>
    );
  }
  return (
    <Card title={t.mfa} description={t.mfaOn}>
      {codes ? (
        <RecoveryCodes codes={codes} onDone={() => setCodes(null)} />
      ) : (
        <>
          <form method="post" onSubmit={(e) => submit(e, "regenerate")} className="flex flex-col gap-3" aria-label={t.regenerateForm}>
            <p className="text-sm">{t.regenerateNote}</p>
            <Field label={t.password} name="password" type="password" autoComplete="current-password" required maxLength={128} />
            <Field label={t.code} name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} required />
            <Button type="submit" variant="secondary" disabled={busy}>
              {t.regenerate}
            </Button>
          </form>
          {mandatory ? (
            <p className="text-sm text-muted">{t.mfaMandatory}</p>
          ) : (
            <form method="post" onSubmit={(e) => submit(e, "disable")} className="flex flex-col gap-3" aria-label={t.disableForm}>
              <p className="text-sm">{t.disableNote}</p>
              <Field label={t.password} name="password" type="password" autoComplete="current-password" required maxLength={128} />
              <Field label={t.code} name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} required />
              <Button type="submit" variant="danger" disabled={busy}>
                {t.disable}
              </Button>
            </form>
          )}
        </>
      )}
      {error && <Alert>{error}</Alert>}
    </Card>
  );
}

function SessionsSection() {
  const [sessions, setSessions] = useState<SessionListItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const t = useMessages().settings.account;
  const formatDate = useFormatDate();

  const load = useCallback(() => {
    api<SessionListItem[]>(AUTH_PATHS.sessions).then(setSessions, (err) => setError(messageFor(err)));
  }, []);
  useEffect(load, [load]);

  async function revoke(id: string) {
    try {
      await api(`${AUTH_PATHS.sessions}/${id}`, { method: "DELETE" });
      load();
    } catch (err) {
      setError(messageFor(err));
    }
  }

  return (
    <Card title={t.sessions} description={t.sessionsDescription}>
      {error && <Alert>{error}</Alert>}
      <ul className="flex flex-col divide-y divide-line-muted text-sm">
        {sessions?.map((s) => (
          <li key={s.id} className="flex items-center justify-between gap-4 py-2">
            <span>
              <span className="font-medium">{s.userAgent ?? t.unknownClient}</span>
              <span className="block text-xs text-muted">
                {s.ip ?? "–"} · {t.lastActive} {formatDate(s.lastSeenAt)} {s.current && t.thisSession}
              </span>
            </span>
            {!s.current && (
              <Button type="button" variant="secondary" onClick={() => revoke(s.id)}>
                {t.endSession}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

function TokensSection() {
  const [tokens, setTokens] = useState<Pat[] | null>(null);
  const [created, setCreated] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const t = useMessages().settings.account;
  const formatDate = useFormatDate();

  const load = useCallback(() => {
    api<Pat[]>(PAT_PATHS.tokens).then(setTokens, (err) => setError(messageFor(err)));
  }, []);
  useEffect(load, [load]);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    const scopes = [form.get("api"), form.get("git")].filter((s): s is string => typeof s === "string" && s !== "");
    if (scopes.length === 0) {
      setError(t.pickScope);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api<CreatePatResponse>(PAT_PATHS.tokens, {
        method: "POST",
        body: {
          name: String(form.get("name") ?? ""),
          scopes,
          expiresInDays: Number(form.get("days")),
        },
      });
      setCreated(res.token);
      formEl.reset();
      load();
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id: string) {
    try {
      await api(`${PAT_PATHS.tokens}/${id}`, { method: "DELETE" });
      load();
    } catch (err) {
      setError(messageFor(err));
    }
  }

  return (
    <Card title={t.tokens} description={t.tokensDescription}>
      {created && (
        <OneTimeSecret label={t.newToken} value={created}>
          <Button type="button" variant="secondary" className="mt-2" onClick={() => setCreated(null)}>
            {t.copiedHide}
          </Button>
        </OneTimeSecret>
      )}
      <form method="post" onSubmit={create} className="grid grid-cols-1 gap-3 sm:grid-cols-3" aria-label={t.createTokenForm}>
        <Field label={t.name} name="name" required maxLength={100} placeholder={t.namePlaceholder} />
        <Field label={t.days} name="days" type="number" min={1} max={365} defaultValue={30} required />
        <div className="hidden sm:block" />
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">{t.apiAccess}</span>
          <select name="api" defaultValue="api:read" className={`${inputClass} w-auto`}>
            <option value="">{t.none}</option>
            <option value="api:read">{t.apiRead}</option>
            <option value="api:write">{t.apiWrite}</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">{t.gitAccess}</span>
          <select name="git" defaultValue="" className={`${inputClass} w-auto`}>
            <option value="">{t.none}</option>
            <option value="repository:read">{t.gitRead}</option>
            <option value="repository:write">{t.gitWrite}</option>
          </select>
        </label>
        <Button type="submit" disabled={busy} className="sm:col-span-3">
          {t.createToken}
        </Button>
      </form>
      {error && <Alert>{error}</Alert>}
      <ul className="flex flex-col divide-y divide-line-muted text-sm">
        {tokens?.map((token) => (
          <li key={token.id} className="flex items-center justify-between gap-4 py-2">
            <span>
              <span className="font-medium">{token.name}</span> <code className="text-xs">{token.prefix}…</code>
              <span className="block text-xs text-muted">{t.tokenMeta(token.scopes.join(", "), formatDate(token.expiresAt), formatDate(token.lastUsedAt))}</span>
            </span>
            <Button type="button" variant="secondary" onClick={() => revoke(token.id)}>
              {t.revoke}
            </Button>
          </li>
        ))}
      </ul>
    </Card>
  );
}
