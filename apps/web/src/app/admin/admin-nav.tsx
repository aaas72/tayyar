import type { ReactNode } from "react";
import { WideShell } from "@/components/ui";

/** Administration: its pages are listed in the left menu (ADR-055 §2); the content uses the full width. */
export function AdminFrame({ children }: { children: ReactNode }) {
  return <WideShell>{children}</WideShell>;
}
