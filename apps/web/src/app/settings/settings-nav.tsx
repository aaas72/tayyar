import type { ReactNode } from "react";
import { WideShell } from "@/components/ui";

/** Account settings: its pages are listed in the left menu (ADR-055 §2); forms stay readable at 960 px. */
export function SettingsFrame({ children }: { children: ReactNode }) {
  return <WideShell width="max-w-[1200px]">{children}</WideShell>;
}
