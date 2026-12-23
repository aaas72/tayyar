"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { ChevronRightIcon } from "@/components/icons";
import { useMessages } from "@/i18n";

/**
 * Rare, hard-to-undo actions (archive, transfer, delete) behind a closed section at the end of
 * a page (ADR-062), so they do not compete with everyday settings. Opens when the URL points at it.
 */
export function DangerZone({ id, children }: { id?: string; children: ReactNode }) {
  const m = useMessages();
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!id) return;
    const open = () => {
      if (window.location.hash === `#${id}` && ref.current) ref.current.open = true;
    };
    open();
    window.addEventListener("hashchange", open);
    return () => window.removeEventListener("hashchange", open);
  }, [id]);
  return (
    <details ref={ref} id={id} className="group scroll-mt-4 rounded-md border border-line bg-canvas">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 text-sm font-semibold text-danger hover:bg-inset [&::-webkit-details-marker]:hidden">
        <ChevronRightIcon className="transition-transform group-open:rotate-90" />
        {m.ui.dangerZone}
      </summary>
      <div className="flex flex-col gap-4 border-t border-line-muted p-4">{children}</div>
    </details>
  );
}
