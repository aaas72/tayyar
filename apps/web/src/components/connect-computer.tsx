"use client";

import { DEVICE_LINK_PATHS, DEVICE_LINK_TOKEN_DAYS, DEVICE_LINK_TTL_MINUTES, type DeviceLink } from "@tayyar/shared";
import { useState } from "react";
import { CopyCommand } from "@/components/copy-command";
import { Alert, Button } from "@/components/ui";
import { useMessages } from "@/i18n";
import { api, messageFor } from "@/lib/api";

/**
 * "Connect your computer" (ADR-080): issues a one-time command. Run in a
 * terminal, it sets the git identity from the account and stores an access
 * token for that computer, so no password or token is typed by hand.
 */
export function ConnectComputer() {
  const t = useMessages().ui.connectComputer;
  const [link, setLink] = useState<DeviceLink | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function issue() {
    setBusy(true);
    setError(null);
    try {
      setLink(await api<DeviceLink>(DEVICE_LINK_PATHS.issue, { method: "POST" }));
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-3 text-sm">
      {!link && (
        <>
          <p className="text-muted">{t.intro}</p>
          <div>
            <Button type="button" onClick={issue} disabled={busy}>
              {t.connect}
            </Button>
          </div>
        </>
      )}
      {link && (
        <>
          <ol className="list-decimal space-y-1 pl-5">
            <li>{t.step1}</li>
            <li>{t.step2}</li>
            <li>{t.step3}</li>
          </ol>
          <CopyCommand command={link.command} label={t.commandLabel} />
          <Alert kind="warning">{t.warning(DEVICE_LINK_TTL_MINUTES)}</Alert>
          <p className="text-xs text-muted">{t.tokenNote(DEVICE_LINK_TOKEN_DAYS)}</p>
          <div>
            <Button type="button" variant="secondary" onClick={issue} disabled={busy}>
              {t.newCommand}
            </Button>
          </div>
        </>
      )}
      {error && <Alert>{error}</Alert>}
    </div>
  );
}
