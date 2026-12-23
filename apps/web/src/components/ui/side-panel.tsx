"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { XIcon } from "@/components/icons";
import { useMessages } from "@/i18n";

/**
 * A panel that slides in from the right over the page (ADR-055 §3): a modal
 * dialog that keeps the list behind it in view. Escape, the backdrop and the
 * close button close it; focus goes to the first field and back afterwards.
 */
export function SidePanel({ title, description, onClose, children }: { title: string; description?: ReactNode; onClose: () => void; children: ReactNode }) {
  const m = useMessages();
  const body = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  // Once per opening: a new onClose from a parent re-render must not move the focus again.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    // The first field of the content, not the close button in the header.
    body.current?.querySelector<HTMLElement>("input:not([type=hidden]), select, textarea, button")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close.current();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      before?.focus?.();
    };
  }, []);
  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label={title}>
      <div className="absolute inset-0 bg-black/30" aria-hidden="true" onClick={onClose} />
      <div className="absolute inset-y-0 right-0 flex w-[440px] max-w-full flex-col border-l border-line bg-canvas shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-line-muted px-5 py-4">
          <div>
            <h2 className="text-lg font-semibold">{title}</h2>
            {description && <p className="mt-1 text-sm text-muted">{description}</p>}
          </div>
          <button type="button" aria-label={m.ui.close} className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted hover:bg-inset hover:text-fg" onClick={onClose}>
            <XIcon />
          </button>
        </div>
        <div ref={body} className="flex-1 overflow-y-auto px-5 py-4">
          {children}
        </div>
      </div>
    </div>
  );
}
