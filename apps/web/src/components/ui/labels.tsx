"use client";

import type { ReactNode } from "react";
import { MergeIcon, PullRequestClosedIcon, PullRequestDraftIcon, PullRequestIcon } from "@/components/icons";
import { useMessages } from "@/i18n";

/** Small count bubble next to tab labels. */
export function Counter({ children, label }: { children: ReactNode; label?: string }) {
  return (
    <span className="ml-1 inline-flex min-w-5 items-center justify-center rounded-full bg-inset px-1.5 text-xs font-medium text-fg" aria-label={label}>
      {children}
    </span>
  );
}

type Tone = "neutral" | "accent" | "success" | "danger" | "attention" | "done";
const TONES: Record<Tone, string> = {
  neutral: "border-line text-muted",
  accent: "border-accent-emphasis/50 text-accent",
  success: "border-success-emphasis/50 text-success",
  danger: "border-danger-emphasis/50 text-danger",
  attention: "border-attention/50 text-attention",
  done: "border-done-emphasis/50 text-done",
};

/** Outlined label (visibility, role, archived …): text, never colour alone. */
export function Label({ tone = "neutral", icon, children }: { tone?: Tone; icon?: ReactNode; children: ReactNode }) {
  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-px text-xs font-medium ${TONES[tone]}`}>
      {icon}
      {children}
    </span>
  );
}

export type PullState = "open" | "draft" | "closed" | "merged";
const STATES: Record<PullState, { cls: string; icon: ReactNode }> = {
  open: { cls: "bg-success-emphasis", icon: <PullRequestIcon /> },
  draft: { cls: "bg-neutral-emphasis", icon: <PullRequestDraftIcon /> },
  closed: { cls: "bg-danger-emphasis", icon: <PullRequestClosedIcon /> },
  merged: { cls: "bg-done-emphasis", icon: <MergeIcon /> },
};

/** Filled pill for pull request state (icon + text). */
export function StateLabel({ state }: { state: PullState }) {
  const s = STATES[state];
  const m = useMessages();
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-sm font-medium text-on-emphasis ${s.cls}`}>
      {s.icon}
      {m.ui.pullState[state]}
    </span>
  );
}
