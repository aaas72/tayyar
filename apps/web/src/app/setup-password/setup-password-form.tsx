"use client";

import { AUTH_PATHS, PASSWORD_MIN_LENGTH, passwordProblems } from "@tayyar/shared";
import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { Alert, Button, Field } from "@/components/ui";
import { api, messageFor } from "@/lib/api";
import { useMessages } from "@/i18n";
import { fill } from "@/i18n/fill";

/**
 * Completes an activation or reset link (ADR-031). The token is in the URL
 * fragment, which the browser never sends to a server; it is read once and
 * removed from the address bar and history entry right away.
 */
export function SetupPasswordForm() {
  const all = useMessages();
  const m = all.pages.setupPassword;
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [password, setPassword] = useState("");

  useEffect(() => {
    function readFragment(initial: boolean) {
      // A later paste of another link into the same tab only changes the fragment (no reload).
      if (!initial && !window.location.hash) return;
      const match = /^#token=([A-Za-z0-9_-]{1,128})$/.exec(window.location.hash);
      setToken(match ? match[1]! : null);
      setDone(false);
      setError(null);
      if (window.location.hash) window.history.replaceState(null, "", window.location.pathname);
    }
    readFragment(true);
    const onHashChange = () => readFragment(false);
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  // Instant feedback; the API decides (it also checks username and e-mail).
  const problems = password ? passwordProblems(password).filter((p) => p !== "contains_username") : [];

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const newPassword = String(form.get("newPassword") ?? "");
    if (newPassword !== String(form.get("confirm") ?? "")) {
      setError(m.mismatch);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api(AUTH_PATHS.passwordReset, { method: "POST", body: { token, newPassword } });
      setDone(true);
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  if (token === undefined) return null;
  if (token === null) {
    return <Alert>{m.badLink}</Alert>;
  }
  if (done) {
    return (
      <Alert kind="success">
        {fill(m.done, {
          link: (
            <Link href="/login" className="font-medium underline">
              {m.signIn}
            </Link>
          ),
        })}
      </Alert>
    );
  }
  return (
    <form method="post" onSubmit={onSubmit} className="flex flex-col gap-4" aria-label={m.form}>
      <Field
        label={m.newPassword}
        name="newPassword"
        type="password"
        autoComplete="new-password"
        required
        maxLength={128}
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        hint={m.hint(PASSWORD_MIN_LENGTH)}
      />
      {problems.length > 0 && (
        <ul className="list-disc pl-5 text-xs text-attention" data-testid="password-problems">
          {problems.map((p) => (
            <li key={p}>{all.rules.passwordProblems[p]}</li>
          ))}
        </ul>
      )}
      <Field label={m.confirm} name="confirm" type="password" autoComplete="new-password" required maxLength={128} />
      {error && <Alert>{error}</Alert>}
      <Button type="submit" disabled={busy || problems.length > 0}>
        {m.submit}
      </Button>
    </form>
  );
}
