"use client";

import type { LabelRef } from "@tayyar/shared";
import { useLayoutEffect, useRef } from "react";

/**
 * A repository label (ADR-058 §4). The user's colour reaches the element
 * through CSSOM (a custom property set from a ref), never a style
 * attribute, so the CSP needs no 'unsafe-inline'. The colour is a dot and
 * a border; the text keeps the normal ink, so contrast never depends on it.
 */
export function IssueLabel({ label, size = "sm" }: { label: Pick<LabelRef, "name" | "color" | "description">; size?: "sm" | "md" }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    ref.current?.style.setProperty("--label-color", /^#[0-9a-f]{6}$/.test(label.color) ? label.color : "#8a98ad");
  }, [label.color]);
  return (
    <span
      ref={ref}
      title={label.description || undefined}
      data-testid={`label-${label.name}`}
      className={`inline-flex max-w-full items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--label-color,var(--color-line))] bg-canvas font-medium text-fg ${
        size === "md" ? "px-2.5 py-0.5 text-sm" : "px-2 py-px text-xs"
      }`}
    >
      <span aria-hidden className="size-2 shrink-0 rounded-full bg-[var(--label-color,var(--color-line))]" />
      <span className="truncate">{label.name}</span>
    </span>
  );
}
