"use client";

import { USER_PREFERENCES_PATH, type UserPreferences } from "@tayyar/shared";
import { useEffect, useState } from "react";
import { Alert, Card, Checkbox } from "@/components/ui";
import { api, messageFor } from "@/lib/api";
import { useRequireSession } from "@/lib/session";
import { useMessages } from "@/i18n";

/** Ayarlar → Bildirimler (ADR-048 §6, ADR-070 §7): e-mail copies, and among them mentions. */
export function NotificationSettings() {
  const info = useRequireSession();
  const [prefs, setPrefs] = useState<UserPreferences | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const t = useMessages().settings.account;

  useEffect(() => {
    if (info) api<UserPreferences>(USER_PREFERENCES_PATH).then(setPrefs, (err) => setError(messageFor(err)));
  }, [info]);

  if (!info) return null;

  async function save(change: Partial<Pick<UserPreferences, "emailNotifications" | "emailMentions">>) {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      setPrefs(await api<UserPreferences>(USER_PREFERENCES_PATH, { method: "PATCH", body: change }));
      setSaved(true);
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title={t.emailNotifications} description={t.emailNotificationsDescription}>
      {error && <Alert>{error}</Alert>}
      {prefs && !prefs.emailAvailable && (
        <Alert kind="info">{t.emailUnavailable}</Alert>
      )}
      {prefs && (
        <Checkbox
          label={t.emailToo}
          hint={t.emailTooHint(info.user.email)}
          checked={prefs.emailNotifications}
          disabled={busy}
          onChange={(e) => void save({ emailNotifications: e.currentTarget.checked })}
        />
      )}
      {prefs && (
        <div className="ml-6">
          <Checkbox
            label={t.mentions}
            hint={t.mentionsHint}
            checked={prefs.emailNotifications && prefs.emailMentions}
            disabled={busy || !prefs.emailNotifications}
            onChange={(e) => void save({ emailMentions: e.currentTarget.checked })}
          />
        </div>
      )}
      {saved && <Alert kind="success">{t.saved}</Alert>}
    </Card>
  );
}
