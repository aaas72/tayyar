"use client";

import { AUTH_PATHS, type AuthFeatures, type LoginResponse } from "@tayyar/shared";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Alert, Button, Field, TextLink } from "@/components/ui";
import { api, messageFor, safeNextPath } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useMessages } from "@/i18n";

export function LoginForm() {
  const router = useRouter();
  const { refresh } = useSession();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const features = useAuthFeatures();
  const m = useMessages();

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formEl = event.currentTarget; // currentTarget is null after the await
    const form = new FormData(formEl);
    setBusy(true);
    setError(null);
    try {
      const res = await api<LoginResponse>(AUTH_PATHS.login, {
        method: "POST",
        body: { login: String(form.get("login") ?? ""), password: String(form.get("password") ?? "") },
      });
      await refresh();
      if (res.status === "MFA_REQUIRED") router.replace("/login/mfa");
      else if (res.status === "MFA_ENROLLMENT_REQUIRED") router.replace("/mfa-setup");
      else router.replace(safeNextPath(new URLSearchParams(window.location.search).get("next")));
    } catch (err) {
      setError(messageFor(err));
      // Never keep the password around after a failed attempt.
      const password = formEl.elements.namedItem("password");
      if (password instanceof HTMLInputElement) password.value = "";
    } finally {
      setBusy(false);
    }
  }

  return (
    <form method="post" onSubmit={onSubmit} className="flex flex-col gap-4" aria-label={m.login.form}>
      <Field label={m.common.loginLabel} name="login" autoComplete="username" required autoFocus />
      <Field label={m.login.password} name="password" type="password" autoComplete="current-password" required maxLength={128} />
      {error && <Alert>{error}</Alert>}
      <Button type="submit" disabled={busy}>
        {busy ? m.login.submitting : m.login.submit}
      </Button>
      {features?.passwordResetByEmail ? (
        <p className="flex flex-wrap justify-between gap-2 text-xs text-muted">
          <TextLink href="/forgot-password">{m.login.forgot}</TextLink>
          <span>{m.login.noAccount}</span>
        </p>
      ) : (
        <p className="text-xs text-muted">{m.login.noAccountOrForgot}</p>
      )}
    </form>
  );
}

/** GET /auth/features; null until known or if it fails (then nothing extra is offered). */
export function useAuthFeatures(): AuthFeatures | null {
  const [features, setFeatures] = useState<AuthFeatures | null>(null);
  useEffect(() => {
    let live = true;
    api<AuthFeatures>(AUTH_PATHS.features).then(
      (f) => live && setFeatures(f),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);
  return features;
}
