"use client";

import type { ReactNode } from "react";
import { AlertIcon, CheckCircleIcon, InfoIcon } from "@/components/icons";
import { useMessages } from "@/i18n";

type Kind = "error" | "success" | "warning" | "info";

const STYLES: Record<Kind, string> = {
  error: "border-danger-emphasis/40 bg-danger-subtle text-fg",
  success: "border-success-emphasis/40 bg-success-subtle text-fg",
  warning: "border-attention/40 bg-attention-subtle text-fg",
  info: "border-accent-emphasis/40 bg-accent-subtle text-fg",
};
const ICONS: Record<Kind, ReactNode> = {
  error: <AlertIcon className="mt-0.5 text-danger" />,
  success: <CheckCircleIcon className="mt-0.5 text-success" />,
  warning: <AlertIcon className="mt-0.5 text-attention" />,
  info: <InfoIcon className="mt-0.5 text-accent" />,
};

/** Flash message; errors are announced (role=alert), the rest politely. */
export function Alert({ kind = "error", children }: { kind?: Kind; children: ReactNode }) {
  return (
    <div role={kind === "error" ? "alert" : "status"} className={`flex gap-2 rounded-md border px-3 py-2.5 text-sm ${STYLES[kind]}`}>
      {ICONS[kind]}
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

/** A secret shown exactly once (activation link, PAT, recovery codes). */
export function OneTimeSecret({ label, value, children }: { label: string; value: string; children?: ReactNode }) {
  const m = useMessages();
  return (
    <Alert kind="warning">
      <p className="font-semibold">{label}</p>
      <p className="mt-1">{m.ui.oneTimeSecret}</p>
      <code className="mt-2 block break-all rounded-md border border-line bg-canvas px-2 py-1.5 font-mono text-xs" data-testid="one-time-secret">
        {value}
      </code>
      {children}
    </Alert>
  );
}

export function Spinner({ label }: { label?: string }) {
  const m = useMessages();
  return (
    <span role="status" className="inline-flex items-center gap-2 text-sm text-muted">
      <span className="size-4 animate-spin rounded-full border-2 border-line border-t-accent" aria-hidden />
      {label ?? m.ui.loading}
    </span>
  );
}
