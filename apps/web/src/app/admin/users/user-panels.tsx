"use client";

import { ADMIN_PATHS, DELETED_USER_DISPLAY_NAMES, PASSWORD_MIN_LENGTH, passwordProblems, type AdminUser, type DeleteUserResponse } from "@tayyar/shared";
import { useState, type FormEvent } from "react";
import { Alert, Button, Field, SidePanel } from "@/components/ui";
import { api, messageFor } from "@/lib/api";
import { useLocale, useMessages } from "@/i18n";

type Target = Pick<AdminUser, "id" | "username" | "email" | "displayName" | "activated">;

/**
 * ADR-077: the ADMIN sets another user's password. The same policy as the
 * user's own password applies (checked here as you type, enforced by the
 * API). The password lives only in this panel's state and goes with it.
 */
export function SetPasswordPanel({ user, onClose, onDone }: { user: Target; onClose: () => void; onDone: (message: string) => void }) {
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const m = useMessages();
  const t = m.admin.users;
  const problems = password ? passwordProblems(password, { username: user.username }) : [];
  const mismatch = repeat.length > 0 && repeat !== password;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (password !== repeat) {
      setError(t.passwordsDiffer);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api<AdminUser>(`${ADMIN_PATHS.users}/${user.id}/password`, { method: "POST", body: { password } });
      setPassword("");
      setRepeat("");
      onDone(t.passwordSet(user.username));
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SidePanel
      title={t.setPassword}
      description={t.setPasswordDescription(user.displayName, user.username, !user.activated)}
      onClose={onClose}
    >
      <form onSubmit={submit} className="flex flex-col gap-4" aria-label={t.setPassword}>
        <Field
          label={t.newPassword}
          name="password"
          type="password"
          autoComplete="new-password"
          required
          maxLength={128}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          hint={t.newPasswordHint(PASSWORD_MIN_LENGTH)}
        />
        {problems.length > 0 && (
          <ul className="list-disc pl-5 text-xs text-attention" data-testid="password-problems">
            {problems.map((p) => (
              <li key={p}>{m.rules.passwordProblems[p]}</li>
            ))}
          </ul>
        )}
        <Field
          label={t.repeatPassword}
          name="repeat"
          type="password"
          autoComplete="new-password"
          required
          maxLength={128}
          value={repeat}
          onChange={(e) => setRepeat(e.target.value)}
          hint={mismatch ? t.passwordsDiffer : undefined}
        />
        {error && <Alert>{error}</Alert>}
        <div className="flex gap-2 pt-2">
          <Button type="submit" disabled={busy || problems.length > 0 || mismatch || !password}>
            {t.submitPassword}
          </Button>
          <Button type="button" variant="secondary" onClick={onClose}>
            {m.admin.cancel}
          </Button>
        </div>
      </form>
    </SidePanel>
  );
}

/**
 * ADR-077: deletes a user after the ADMIN types the user name. A user who
 * left no trace is removed; otherwise the account is anonymised and their
 * work stays under a placeholder name. The API checks the name again.
 */
export function DeleteUserPanel({ user, onClose, onDone }: { user: Target; onClose: () => void; onDone: (message: string) => void }) {
  const [confirm, setConfirm] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const m = useMessages();
  const { locale } = useLocale();
  const t = m.admin.users;
  const matches = confirm.trim() === user.username;
  const reasonText = reason.trim();
  const reasonBad = reasonText.length > 0 && reasonText.length < 3;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!matches || reasonBad) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api<DeleteUserResponse>(`${ADMIN_PATHS.users}/${user.id}`, {
        method: "DELETE",
        body: { confirm: confirm.trim(), ...(reasonText ? { reason: reasonText } : {}) },
      });
      onDone(
        res.outcome === "removed"
          ? t.removed(user.username)
          : t.anonymised(user.username, DELETED_USER_DISPLAY_NAMES[locale]),
      );
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SidePanel title={t.deleteUser} description={`${user.displayName} (${user.username})`} onClose={onClose}>
      <form onSubmit={submit} className="flex flex-col gap-4" aria-label={t.deleteUser}>
        <div className="flex flex-col gap-2 text-sm">
          <p>{t.cannotUndo}</p>
          <ul className="list-disc pl-5 text-muted">
            <li>{t.deleteNoTrace}</li>
            <li>{t.deleteTrace(DELETED_USER_DISPLAY_NAMES[locale])}</li>
            <li>{t.deleteAccess}</li>
            <li>{t.deleteRepos}</li>
          </ul>
        </div>
        <Field
          label={t.typeUsername(user.username)}
          name="confirm"
          autoComplete="off"
          required
          maxLength={64}
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
        />
        <Field
          label={t.reason}
          name="reason"
          maxLength={500}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          hint={reasonBad ? t.reasonShort : t.reasonAudited}
        />
        {error && <Alert>{error}</Alert>}
        <div className="flex gap-2 pt-2">
          <Button type="submit" variant="danger" disabled={busy || !matches || reasonBad}>
            {t.deleteUser}
          </Button>
          <Button type="button" variant="secondary" onClick={onClose}>
            {m.admin.cancel}
          </Button>
        </div>
      </form>
    </SidePanel>
  );
}
