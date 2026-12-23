"use client";

import type { NotificationCount } from "@tayyar/shared";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { BellIcon } from "@/components/icons";
import { useMessages } from "@/i18n";
import { api } from "@/lib/api";

/** Refresh interval while the tab is visible. */
const POLL_MS = 60_000;

/**
 * Bell in the bar above the content (ADR-042 §11): unread count from the API, refreshed on
 * navigation, when the tab becomes visible, and once a minute. A failed
 * request keeps the last value; the bell is only a hint.
 */
export function NotificationBell() {
  const m = useMessages();
  const pathname = usePathname();
  const [unread, setUnread] = useState(0);

  useEffect(() => {
    let alive = true;
    const load = () => {
      if (document.visibilityState === "hidden") return;
      api<NotificationCount>("/api/v1/notifications/count").then(
        (c) => alive && setUnread(c.unread),
        () => undefined,
      );
    };
    load();
    const timer = setInterval(load, POLL_MS);
    document.addEventListener("visibilitychange", load);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, [pathname]);

  const label = unread > 0 ? m.ui.notificationBell.unread(unread) : m.ui.notificationBell.label;
  return (
    <Link
      href="/notifications"
      aria-label={label}
      title={label}
      aria-current={pathname === "/notifications" ? "page" : undefined}
      className="relative flex h-8 w-8 items-center justify-center rounded-md border border-line bg-canvas text-muted hover:text-fg"
    >
      <BellIcon />
      {unread > 0 && <span data-testid="notification-dot" className="absolute -top-0.5 -right-0.5 size-2.5 rounded-full border-2 border-canvas bg-accent-emphasis" />}
    </Link>
  );
}
