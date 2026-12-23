"use client";

import type { TemplateScope } from "@tayyar/shared";
import { Label } from "@/components/ui";
import { useMessages } from "@/i18n";

/** ADR-065 §8: marks a template repository; nothing for an ordinary one. */
export function TemplateLabel({ scope }: { scope: TemplateScope | null | undefined }) {
  const m = useMessages();
  if (!scope) return null;
  return <Label tone="accent">{scope === "EVERYONE" ? m.ui.template.everyone : m.ui.template.ordinary}</Label>;
}

/** The new repository form, preselecting this template. */
export const templateHref = (fullName: string) => `/repos/new?template=${encodeURIComponent(fullName)}`;
