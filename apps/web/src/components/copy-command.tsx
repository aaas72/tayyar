"use client";

import { useState } from "react";
import { CheckIcon, CopyIcon } from "@/components/icons";
import { IconButton } from "@/components/ui";
import { useMessages } from "@/i18n";

/** A one-line command in a read-only box with a copy button (ADR-080, ADR-082). */
export function CopyCommand({ command, label }: { command: string; label: string }) {
  const m = useMessages();
  const [copied, setCopied] = useState<string | null>(null);
  const done = copied === command;
  return (
    <div className="flex items-stretch overflow-hidden rounded-md border border-line bg-canvas focus-within:border-accent-emphasis">
      <input readOnly aria-label={label} value={command} className="min-w-0 flex-1 bg-canvas px-2 py-1.5 font-mono text-xs outline-none" onFocus={(e) => e.currentTarget.select()} />
      <IconButton
        label={done ? m.ui.copyCommand.copied : m.ui.copyCommand.copy}
        icon={done ? <CheckIcon className="text-success" /> : <CopyIcon />}
        variant="secondary"
        className="rounded-none border-0 border-l border-line"
        onClick={() => {
          void navigator.clipboard?.writeText(command).then(() => setCopied(command));
        }}
      />
    </div>
  );
}
