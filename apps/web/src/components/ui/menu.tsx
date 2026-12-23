"use client";

import { useEffect, useRef, type ReactNode } from "react";

/**
 * Disclosure menu on <details> (ADR-041 §6): works without JavaScript,
 * closes on Escape (focus back on the toggle), on a click outside and after
 * an item is chosen (with closeOnSelect false only after a link, for menus that hold
 * controls such as the clone box). Items are ordinary links and buttons, so they keep
 * their roles and names.
 *
 * Open, the panel is placed against the viewport (position: fixed, set through
 * the CSSOM, which the CSP allows), so a scrolling or clipping parent such as a
 * table's overflow box cannot cut it off. It opens upwards when there is no room
 * below. Without JavaScript it stays absolutely positioned under the toggle.
 */
export function Menu({
  summary,
  label,
  children,
  align = "right",
  summaryClassName = "",
  width = "w-56",
  closeOnSelect = true,
}: {
  summary: ReactNode;
  label: string;
  children: ReactNode;
  align?: "left" | "right";
  summaryClassName?: string;
  width?: string;
  closeOnSelect?: boolean;
}) {
  const ref = useRef<HTMLDetailsElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const details = ref.current;
    const panel = panelRef.current;
    const summary = details?.querySelector("summary");
    if (!details || !panel || !summary) return;
    const place = () => {
      if (!details.open) return;
      placeMenuPanel(panel, summary.getBoundingClientRect(), align);
    };
    const onToggle = () => (details.open ? place() : panel.removeAttribute("style"));
    details.addEventListener("toggle", onToggle);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      details.removeEventListener("toggle", onToggle);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [align]);

  useEffect(() => {
    const details = ref.current;
    if (!details) return;
    const onDocClick = (e: MouseEvent) => {
      if (details.open && !details.contains(e.target as Node)) details.open = false;
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && details.open) {
        details.open = false;
        details.querySelector("summary")?.focus();
      }
    };
    document.addEventListener("click", onDocClick);
    details.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("click", onDocClick);
      details.removeEventListener("keydown", onKey);
    };
  }, []);

  return (
    <details ref={ref} className="relative">
      <summary aria-label={label} title={label} className={`flex cursor-pointer items-center gap-1 rounded-md ${summaryClassName}`}>
        {summary}
      </summary>
      <div
        ref={panelRef}
        className={`absolute z-30 mt-1.5 ${width} ${align === "right" ? "right-0" : "left-0"} overflow-hidden rounded-md border border-line bg-canvas py-1 text-sm shadow-lg shadow-black/10`}
        onClick={(e) => {
          if ((e.target as HTMLElement).closest(closeOnSelect ? "a,button" : "a")) ref.current?.removeAttribute("open");
        }}
      >
        {children}
      </div>
    </details>
  );
}

const GAP = 6;
const EDGE = 8;

/**
 * Places an open menu panel next to its toggle, inside the viewport: below
 * when it fits (or when it fits above no better), otherwise above; aligned to
 * the toggle's right or left edge and pushed back in from the sides. A panel
 * taller than the room it gets scrolls.
 */
export function placeMenuPanel(panel: HTMLElement, toggle: DOMRect, align: "left" | "right"): void {
  const width = panel.offsetWidth;
  const height = panel.scrollHeight;
  const viewW = document.documentElement.clientWidth || window.innerWidth;
  const viewH = window.innerHeight;
  const roomBelow = viewH - toggle.bottom - GAP - EDGE;
  const roomAbove = toggle.top - GAP - EDGE;
  const below = height <= roomBelow || roomBelow >= roomAbove;
  const room = Math.max(0, below ? roomBelow : roomAbove);
  const shown = Math.min(height, room);
  const top = below ? toggle.bottom + GAP : toggle.top - GAP - shown;
  const wanted = align === "right" ? toggle.right - width : toggle.left;
  const left = Math.max(EDGE, Math.min(wanted, viewW - width - EDGE));
  const st = panel.style;
  st.position = "fixed";
  st.top = `${Math.round(top)}px`;
  st.left = `${Math.round(left)}px`;
  st.right = "auto";
  st.marginTop = "0";
  st.maxHeight = `${Math.round(room)}px`;
  st.overflowY = height > room ? "auto" : "";
}

export const menuItemClass = "flex w-full items-center gap-2 px-3 py-1.5 text-left text-fg hover:bg-accent-emphasis hover:text-on-emphasis";

export function MenuDivider() {
  return <div role="separator" className="my-1 border-t border-line-muted" />;
}

export function MenuHeading({ children }: { children: ReactNode }) {
  return <div className="px-3 py-1.5 text-xs text-muted">{children}</div>;
}
