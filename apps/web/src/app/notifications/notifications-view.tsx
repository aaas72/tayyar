"use client";

import type { NotificationList } from "@tayyar/shared";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { BellIcon, CheckIcon } from "@/components/icons";
import { Alert, Box, BoxHeader, BoxList, Button, EmptyState, IconButton, Pagination, RelativeTime } from "@/components/ui";
import { api } from "@/lib/api";
import { notificationHref, NOTIFICATION_ICONS } from "@/lib/notification";
import { NOTIFICATION_TEXT, pullMessage } from "@/lib/pull";
import { useRequireSession } from "@/lib/session";
import { useMessages } from "@/i18n";

/** `/notifications`: unread (default) or all, newest first (ADR-042 §11). */
export function NotificationsView() {
  const m = useMessages().pages.notifications;
  const info = useRequireSession();
  const search = useSearchParams();
  const router = useRouter();
  const filter = search.get("filter") === "all" ? "all" : "unread";
  const page = Math.max(1, Number(search.get("page")) || 1);
  const [list, setList] = useState<NotificationList | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    () =>
      api<NotificationList>(`/api/v1/notifications?${new URLSearchParams({ filter, page: String(page) })}`).then(
        (l) => {
          setList(l);
          setError(null);
        },
        (err) => setError(pullMessage(err)),
      ),
    [filter, page],
  );
  useEffect(() => {
    if (info) void load();
  }, [info, load]);

  if (!info) return null;

  const markRead = (id: string) => api(`/api/v1/notifications/${id}/read`, { method: "POST" }).catch(() => undefined);
  async function readAll() {
    try {
      await api("/api/v1/notifications/read-all", { method: "POST" });
      await load();
    } catch (err) {
      setError(pullMessage(err));
    }
  }
  const tab = (key: "unread" | "all", label: string) => (
    <Link
      href={key === "all" ? "/notifications?filter=all" : "/notifications"}
      aria-current={filter === key ? "page" : undefined}
      className={filter === key ? "font-semibold text-fg" : "text-muted hover:text-fg"}
    >
      {label}
    </Link>
  );

  return (
    <>
      {error && <Alert>{error}</Alert>}
      <Box>
        <BoxHeader className="flex flex-wrap items-center gap-4 text-sm">
          {tab("unread", m.unread)}
          {tab("all", m.all)}
          <span className="flex-1" />
          <Button size="sm" variant="secondary" onClick={readAll} disabled={!list || list.items.every((n) => n.readAt)} leading={<CheckIcon />}>
            {m.markAllRead}
          </Button>
        </BoxHeader>
        {list && list.items.length === 0 ? (
          <EmptyState icon={<BellIcon size={24} />} title={filter === "unread" ? m.emptyUnread : m.empty} />
        ) : (
          <BoxList aria-label={m.list}>
            {list?.items.map((n) => {
              const href = notificationHref(n);
              return (
                <li key={n.id} data-testid={`notification-${n.id}`} className={`flex items-start gap-3 px-4 py-3 text-sm ${n.readAt ? "text-muted" : ""}`}>
                  <span className="mt-0.5 text-muted">{NOTIFICATION_ICONS[n.type]}</span>
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="text-xs text-muted">
                      {n.repository} {n.subject.kind === "security" ? `· ${m.alerts(n.subject.number)}` : `#${n.subject.number}`}
                    </span>
                    <Link
                      href={href}
                      className={`break-words hover:text-accent ${n.readAt ? "" : "font-semibold text-fg"}`}
                      onClick={(e) => {
                        if (n.readAt) return;
                        e.preventDefault();
                        void markRead(n.id).then(() => router.push(href));
                      }}
                    >
                      {n.subject.title}
                    </Link>
                    <span className="text-xs text-muted">
                      {n.actor} {NOTIFICATION_TEXT[n.type]} · <RelativeTime value={n.createdAt} />
                    </span>
                  </div>
                  {!n.readAt && (
                    <IconButton
                      size="sm"
                      label={m.markRead}
                      icon={<CheckIcon />}
                      onClick={() => {
                        void markRead(n.id).then(load);
                      }}
                    />
                  )}
                </li>
              );
            })}
          </BoxList>
        )}
      </Box>
      {list && list.total > list.pageSize && (
        <Pagination page={list.page} pages={Math.ceil(list.total / list.pageSize)} onPage={(p) => router.push(`/notifications?${new URLSearchParams({ ...(filter === "all" ? { filter } : {}), page: String(p) })}`)} />
      )}
    </>
  );
}
