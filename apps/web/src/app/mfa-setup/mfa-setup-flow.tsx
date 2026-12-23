"use client";

import { MFA_PATHS, type RecoveryCodesResponse, type TotpSetupResponse } from "@tayyar/shared";
import { useRouter } from "next/navigation";
import QRCode from "qrcode";
import { useEffect, useState, type FormEvent } from "react";
import { RecoveryCodes } from "@/components/recovery-codes";
import { Alert, Button, Field } from "@/components/ui";
import { api, messageFor } from "@/lib/api";
import { useRequireSession, useSession } from "@/lib/session";
import { useMessages } from "@/i18n";

type Step =
  | { kind: "password" }
  | { kind: "scan"; setup: TotpSetupResponse; qr: string | null }
  | { kind: "codes"; codes: string[] };

/**
 * TOTP enrollment (SECURITY §5.2): password -> QR / secret -> code ->
 * recovery codes. Mandatory for ADMIN and AUDITOR (their session stays in
 * MFA_ENROLLMENT until this completes), optional for everyone else.
 */
export function MfaSetupFlow() {
  const m = useMessages().pages.mfaSetup;
  const info = useRequireSession({ allowEnrollment: true });
  const { refresh } = useSession();
  const router = useRouter();
  const [step, setStep] = useState<Step>({ kind: "password" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    // Already set up, or MFA is off on this installation (ADR-061): nothing to do here.
    if ((info?.user.mfaEnabled || info?.user.mfaAvailable === false) && step.kind === "password") router.replace("/settings/security");
  }, [info, step.kind, router]);

  if (!info) return null;
  const mandatory = info.session.state === "MFA_ENROLLMENT";

  async function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const password = String(new FormData(event.currentTarget).get("password") ?? "");
    setBusy(true);
    setError(null);
    try {
      const setup = await api<TotpSetupResponse>(MFA_PATHS.totpSetup, { method: "POST", body: { password } });
      // Rendered locally: the secret never leaves the browser for a QR service.
      const qr = await QRCode.toDataURL(setup.otpauthUri, { margin: 1, width: 200 }).catch(() => null);
      setStep({ kind: "scan", setup, qr });
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = String(new FormData(event.currentTarget).get("code") ?? "");
    setBusy(true);
    setError(null);
    try {
      const res = await api<RecoveryCodesResponse>(MFA_PATHS.totpConfirm, { method: "POST", body: { code } });
      // The session was rotated: new cookie, new CSRF token.
      await refresh();
      setStep({ kind: "codes", codes: res.recoveryCodes });
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {mandatory && step.kind !== "codes" && (
        <Alert kind="warning">{m.mandatory}</Alert>
      )}
      {step.kind === "password" && (
        <form method="post" onSubmit={start} className="flex flex-col gap-4" aria-label={m.passwordForm}>
          <Field label={m.password} name="password" type="password" autoComplete="current-password" required maxLength={128} />
          {error && <Alert>{error}</Alert>}
          <Button type="submit" disabled={busy}>
            {m.continue}
          </Button>
        </form>
      )}
      {step.kind === "scan" && (
        <form method="post" onSubmit={confirm} className="flex flex-col gap-4" aria-label={m.codeForm}>
          <p className="text-sm">{m.scan}</p>
          {step.qr && (
            // eslint-disable-next-line @next/next/no-img-element -- data: URL generated in the browser
            <img src={step.qr} alt={m.qrAlt} width={200} height={200} className="rounded bg-white p-2" />
          )}
          <code className="break-all rounded bg-subtle px-2 py-1 font-mono text-sm" data-testid="totp-secret">
            {step.setup.secret.match(/.{1,4}/g)?.join(" ")}
          </code>
          <Field
            label={m.code}
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={7}
            required
            autoFocus
          />
          {error && <Alert>{error}</Alert>}
          <Button type="submit" disabled={busy}>
            {m.enable}
          </Button>
        </form>
      )}
      {step.kind === "codes" && <RecoveryCodes codes={step.codes} onDone={() => router.replace("/")} />}
    </div>
  );
}
