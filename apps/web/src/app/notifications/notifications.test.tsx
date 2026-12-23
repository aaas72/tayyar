import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NotificationBell } from "@/components/notification-bell";
import { SessionProvider } from "@/lib/session";
import { LocaleProvider } from "@/i18n";
import { syncCurrentLocale } from "@/i18n/dictionaries";
import { mockApi, sessionInfo } from "@/test-utils";
import { NotificationsView } from "./notifications-view";

const nav = vi.hoisted(() => ({ router: { replace: vi.fn(), push: vi.fn() }, search: new URLSearchParams(), pathname: "/" }));
vi.mock("next/navigation", () => ({ useRouter: () => nav.router, usePathname: () => nav.pathname, useSearchParams: () => nav.search }));

beforeEach(() => {
  nav.router.push.mockReset();
  nav.search = new URLSearchParams();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const wrap = (ui: ReactNode) => render(<SessionProvider>{ui}</SessionProvider>);
const session = { status: 200, body: sessionInfo({ mfaEnabled: true }) };
const now = new Date().toISOString();
const XSS = '<img src=x onerror="alert(1)">';
const note = (id: string, type: string, readAt: string | null = null) => ({
  id,
  type,
  repository: "ayse/demo",
  subject: { kind: "pull_request", number: 7, title: `Başlık ${XSS}` },
  actor: "mehmet",
  readAt,
  createdAt: now,
});
const ID1 = "00000000-0000-7000-8000-0000000000n1";
const ID2 = "00000000-0000-7000-8000-0000000000n2";

describe("NotificationBell", () => {
  it("shows the unread count in its name and a dot", async () => {
    mockApi({ "GET /api/v1/notifications/count": { status: 200, body: { unread: 3 } } });
    render(<NotificationBell />);
    const link = await screen.findByRole("link", { name: "Bildirimler (3 okunmamış)" });
    expect(link.getAttribute("href")).toBe("/notifications");
    expect(screen.getByTestId("notification-dot")).toBeTruthy();
  });

  it("no unread, or the count failed: a plain bell", async () => {
    const calls = mockApi({ "GET /api/v1/notifications/count": { status: 500, body: {} } });
    render(<NotificationBell />);
    await waitFor(() => expect(calls.length).toBe(1));
    expect(screen.getByRole("link", { name: "Bildirimler" })).toBeTruthy();
    expect(screen.queryByTestId("notification-dot")).toBeNull();
  });
});

describe("NotificationsView", () => {
  it("lists notifications as text, marks one read before opening it, marks all read", async () => {
    const calls = mockApi({
      "GET /api/v1/auth/session": session,
      "GET /api/v1/notifications": {
        status: 200,
        body: { items: [note(ID1, "pull_request.review_requested"), note(ID2, "pull_request.merged", now)], page: 1, pageSize: 25, total: 2 },
      },
      [`POST /api/v1/notifications/${ID1}/read`]: { status: 204 },
      "POST /api/v1/notifications/read-all": { status: 204 },
    });
    wrap(<NotificationsView />);
    const first = await screen.findByTestId(`notification-${ID1}`);
    expect(first.textContent).toContain("ayse/demo #7");
    expect(first.textContent).toContain("mehmet sizden inceleme istedi");
    expect(document.querySelector("img[onerror]")).toBeNull();
    expect(within(screen.getByTestId(`notification-${ID2}`)).queryByRole("button", { name: "Okundu işaretle" })).toBeNull();

    fireEvent.click(within(first).getByRole("link", { name: `Başlık ${XSS}` }));
    await waitFor(() => expect(nav.router.push).toHaveBeenCalledWith("/ayse/demo/pull/7"));
    expect(calls.some((c) => c.method === "POST" && c.url === `/api/v1/notifications/${ID1}/read`)).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Tümünü okundu işaretle" }));
    await waitFor(() => expect(calls.some((c) => c.url === "/api/v1/notifications/read-all")).toBe(true));
  });

  it("empty unread list; the all filter asks for all", async () => {
    nav.search = new URLSearchParams({ filter: "all" });
    const calls = mockApi({
      "GET /api/v1/auth/session": session,
      "GET /api/v1/notifications": { status: 200, body: { items: [], page: 1, pageSize: 25, total: 0 } },
    });
    wrap(<NotificationsView />);
    expect(await screen.findByText("Bildirim yok.")).toBeTruthy();
    expect(new URL(calls.find((c) => c.url.startsWith("/api/v1/notifications"))!.url, "http://x").searchParams.get("filter")).toBe("all");
  });
});

describe("NotificationsView in English (ADR-084)", () => {
  afterEach(() => syncCurrentLocale("tr"));

  it("tabs, actions and the empty state are in English", async () => {
    mockApi({ "GET /api/v1/auth/session": session, "GET /api/v1/notifications": { status: 200, body: { items: [], page: 1, pageSize: 25, total: 0 } } });
    render(
      <LocaleProvider initial="en">
        <SessionProvider>
          <NotificationsView />
        </SessionProvider>
      </LocaleProvider>,
    );
    expect(await screen.findByText("No unread notifications.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Unread" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("link", { name: "All" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Mark all as read" })).toBeTruthy();
  });
});
