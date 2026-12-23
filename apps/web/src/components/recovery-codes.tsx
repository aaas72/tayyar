"use client";

import { useState } from "react";
import { useMessages } from "@/i18n";
import { Alert, Button } from "./ui";

/** Shown once after enrollment or regeneration; the user must confirm saving them. */
export function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const m = useMessages();
  const [saved, setSaved] = useState(false);
  return (
    <div className="flex flex-col gap-4">
      <Alert kind="warning">{m.ui.recoveryCodes.warning}</Alert>
      <ol className="grid grid-cols-2 gap-2 font-mono text-sm" data-testid="recovery-codes">
        {codes.map((code) => (
          <li key={code} className="rounded border border-line bg-canvas px-2 py-1">
            {code}
          </li>
        ))}
      </ol>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
        {m.ui.recoveryCodes.saved}
      </label>
      <Button type="button" disabled={!saved} onClick={onDone}>
        {m.ui.recoveryCodes.continue}
      </Button>
    </div>
  );
}
