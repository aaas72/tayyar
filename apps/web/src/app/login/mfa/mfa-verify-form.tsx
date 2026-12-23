"use client";

import { MFA_PATHS } from "@tayyar/shared";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Alert, Button, Field } from "@/components/ui";
import { ApiError, api, messageFor } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useMessages } from "@/i18n";

/** Second login step (MFA_PENDING session): TOTP code or a recovery code. */
export function MfaVerifyForm() {
  const pages = useMessages().pages;
  const m = pages.mfaVerify;
  const router = useRouter();
  const { state, refresh } = useSession();
  const [mode, setMode] = useState<"totp" | "recovery">("totp");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (state.status === "anonymous") router.replace("/login");
    if (state.status === "authenticated" && state.info.session.state !== "MFA_PENDING") router.replace("/");
  }, [state, router]);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = String(new FormData(event.currentTarget).get("code") ?? "");
    setBusy(true);
    setError(null);
    try {
      await api(MFA_PATHS.verify, {
        method: "POST",
        body: mode === "totp" ? { code: value } : { recoveryCode: value },
      });
      await refresh();
      router.replace("/");
    } catch (err) {
      if (err instanceof ApiError && (err.code === "mfa_attempts_exceeded" || err.status === 401 && err.code === "authentication_required")) {
        await refresh();
        router.replace("/login");
        return;
      }
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form method="post" onSubmit={onSubmit} className="flex flex-col gap-4" aria-label={pages.mfaVerifyTitle}>
      {mode === "totp" ? (
        <Field
          key="totp"
          label={m.code}
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9 ]{6,7}"
          maxLength={7}
          required
          autoFocus
          hint={m.codeHint}
        />
      ) : (
        <Field
          key="recovery"
          label={m.recovery}
          name="code"
          autoComplete="off"
          maxLength={40}
          required
          autoFocus
          hint={m.recoveryHint}
        />
      )}
      {error && <Alert>{error}</Alert>}
      <Button type="submit" disabled={busy}>
        {m.submit}
      </Button>
      <button
        type="button"
        className="text-left text-sm text-muted underline"
        onClick={() => {
          setMode(mode === "totp" ? "recovery" : "totp");
          setError(null);
        }}
      >
        {mode === "totp" ? m.useRecovery : m.useTotp}
      </button>
    </form>
  );
}
