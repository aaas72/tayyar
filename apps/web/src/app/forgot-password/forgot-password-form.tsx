"use client";

import { AUTH_PATHS } from "@tayyar/shared";
import { useState, type FormEvent } from "react";
import { Alert, Button, Field, TextLink } from "@/components/ui";
import { api, ApiError, messageFor } from "@/lib/api";
import { useAuthFeatures } from "../login/login-form";
import { useMessages } from "@/i18n";

/**
 * "Forgot password" (ADR-048 §5). The answer never says whether the account
 * exists, so the page shows the same text in every case.
 */
export function ForgotPasswordForm() {
  const features = useAuthFeatures();
  const [sent, setSent] = useState(false);
  const [off, setOff] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const m = useMessages();
  const t = m.forgotPassword;

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const login = String(new FormData(event.currentTarget).get("login") ?? "");
    setBusy(true);
    setError(null);
    try {
      await api<void>(AUTH_PATHS.passwordForgot, { method: "POST", body: { login } });
      setSent(true);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) setOff(true);
      else setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  const back = (
    <p className="text-sm">
      <TextLink href="/login">{m.common.backToSignIn}</TextLink>
    </p>
  );

  if (off || features?.passwordResetByEmail === false)
    return (
      <div className="flex flex-col gap-4">
        <Alert kind="info">{t.disabled}</Alert>
        {back}
      </div>
    );

  if (sent)
    return (
      <div className="flex flex-col gap-4">
        <Alert kind="success">{t.sent}</Alert>
        <p className="text-sm text-muted">{t.notArrived}</p>
        {back}
      </div>
    );

  return (
    <form method="post" onSubmit={onSubmit} className="flex flex-col gap-4" aria-label={t.form}>
      <p className="text-sm text-muted">{t.intro}</p>
      <Field label={m.common.loginLabel} name="login" autoComplete="username" required autoFocus maxLength={254} />
      {error && <Alert>{error}</Alert>}
      <Button type="submit" disabled={busy}>
        {busy ? t.submitting : t.submit}
      </Button>
      {back}
    </form>
  );
}
